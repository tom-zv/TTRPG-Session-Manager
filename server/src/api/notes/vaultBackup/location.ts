import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "src/api/HttpErrors.js";
import { serverConfig } from "src/config/server-config.js";
import { VAULT_NOT_CONFIGURED, getVaultDir, vaultIdentity } from "../vaultStore.js";
import { BACKUP_ID, INVENTORIES, isHash } from "./format.js";

export const VAULTS_FOLDER = "vaults";
export const RECOVERED_FOLDER = "recovered";
const VAULT_RECORD = "vault.json";

/** What `vault.json` holds. It finds a store whose vault is gone, and never leaves the server. */
interface VaultRecord {
  vaultId: string;
  name: string;
  realPath: string;
  configuredPath: string;
}

export type BackupLocation =
  | { state: "unset" }
  | { state: "unusable"; reason: string }
  /** `base` is the real path of the configured folder. */
  | { state: "ready"; base: string };

/** The configured vault and where its backups are, resolved again for every request. */
export interface BackupContext {
  /** The vault as configured. */
  configured: string;
  /** Its real path; null when the folder is missing. */
  root: string | null;
  location: BackupLocation;
  /** Null when the vault is missing and the location holds no backups of it. */
  vaultId: string | null;
  /** The folder with this vault's backups, which may not exist yet; null without a location or vaultId. */
  store: string | null;
}

export const LOCATION_UNSET = "No backup folder is configured (NOTES_BACKUP_DIR in server/.env)";

function backupDir(): string | null {
  return process.env.NOTES_BACKUP_DIR?.trim() || null;
}

export const isBackupConfigured = (): boolean => backupDir() !== null;

/** Tells one configured vault and location from another, for what is remembered between requests. */
export const configurationKey = (): string => JSON.stringify([getVaultDir(), backupDir()]);

async function statOf(abs: string): Promise<BigIntStats | null> {
  try {
    return await fs.stat(abs, { bigint: true });
  } catch {
    return null;
  }
}

/** The real path, or the path itself when nothing is there. */
async function realOr(abs: string): Promise<string> {
  try {
    return await fs.realpath(abs);
  } catch {
    return path.resolve(abs);
  }
}

/**
 * Whether `inner` is `outer` or lies below it. Folders are also compared by identity, because a
 * Windows drive accepts one folder under names that differ in case.
 */
async function isWithin(outer: string, inner: string): Promise<boolean> {
  const relative = path.relative(outer, inner);
  if (relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) return true;
  const target = await statOf(outer);
  if (target === null || target.ino === 0n) return false;
  for (let folder = inner; ; folder = path.dirname(folder)) {
    const stats = await statOf(folder);
    if (stats !== null && stats.dev === target.dev && stats.ino === target.ino) return true;
    if (folder === path.dirname(folder)) return false;
  }
}

/** Checks the configured location against the vault at `vault`. Creates nothing. */
async function locate(vault: string): Promise<BackupLocation> {
  const dir = backupDir();
  if (dir === null) return { state: "unset" };
  const unusable = (reason: string): BackupLocation => ({ state: "unusable", reason });
  if (!path.isAbsolute(dir)) return unusable("The backup folder must be set as an absolute path");
  const stats = await statOf(dir);
  if (stats === null) return unusable("The backup folder cannot be found. If it is on another drive, connect the drive");
  if (!stats.isDirectory()) return unusable("The backup location is not a folder");

  const base = await fs.realpath(dir);
  const stores = await realOr(path.join(base, VAULTS_FOLDER));
  const recovered = await realOr(path.join(base, RECOVERED_FOLDER));
  const publicDir = await realOr(serverConfig.publicDir);
  for (const folder of [base, stores, recovered]) {
    if (await isWithin(vault, folder)) return unusable("The backup folder is inside the notes vault. Choose a folder outside it");
    if (await isWithin(publicDir, folder)) return unusable("The backup folder is inside the folder this server publishes. Choose another one");
  }
  // A recovered copy may be used as the vault: nothing but new folders is ever written beside it.
  const isRecoveredCopy = await isWithin(recovered, vault);
  if (await isWithin(stores, vault) || (!isRecoveredCopy && await isWithin(base, vault))) {
    return unusable("The notes vault is inside the backup folder. Choose a folder outside the vault");
  }
  return { state: "ready", base };
}

async function readVaultRecord(store: string): Promise<VaultRecord | null> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(path.join(store, VAULT_RECORD), "utf8"));
    if (typeof value !== "object" || value === null) return null;
    if (!("vaultId" in value) || !("name" in value) || !("realPath" in value) || !("configuredPath" in value)) return null;
    const { vaultId, name, realPath, configuredPath } = value;
    if (typeof vaultId !== "string" || typeof name !== "string" || typeof realPath !== "string"
      || typeof configuredPath !== "string") return null;
    return { vaultId, name, realPath, configuredPath };
  } catch {
    return null;
  }
}

/** The bytes `vault.json` should have, or null when it already says so. */
export async function newVaultRecord(store: string, vaultId: string, root: string, configured: string): Promise<Buffer | null> {
  const record: VaultRecord = { vaultId, name: path.basename(root), realPath: root, configuredPath: configured };
  const current = await readVaultRecord(store);
  if (current !== null && JSON.stringify(current) === JSON.stringify(record)) return null;
  return Buffer.from(JSON.stringify(record), "utf8");
}

export const VAULT_RECORD_NAME = VAULT_RECORD;

async function newestBackup(store: string): Promise<string> {
  const names = await fs.readdir(path.join(store, INVENTORIES)).catch(() => []);
  return names.filter(name => name.endsWith(".json") && BACKUP_ID.test(name.slice(0, -5))).sort().at(-1) ?? "";
}

/** The ID of the missing vault once configured as `configured`; of several, the one backed up last. */
async function findVaultId(base: string, configured: string): Promise<string | null> {
  const ids = (await fs.readdir(path.join(base, VAULTS_FOLDER)).catch(() => [])).filter(isHash);
  let found: { vaultId: string; newest: string } | null = null;
  for (const vaultId of ids) {
    const store = path.join(base, VAULTS_FOLDER, vaultId);
    const record = await readVaultRecord(store);
    if (record?.vaultId !== vaultId || (record.configuredPath !== configured && record.realPath !== configured)) continue;
    const newest = await newestBackup(store);
    if (found === null || newest > found.newest) found = { vaultId, newest };
  }
  return found?.vaultId ?? null;
}

/** 503 when no vault is configured. Anything else that is wrong is told by the answer. */
export async function resolveBackupContext(): Promise<BackupContext> {
  const configured = getVaultDir();
  if (configured === null) throw new HttpError(503, VAULT_NOT_CONFIGURED);
  let root: string | null = null;
  try {
    const real = await fs.realpath(configured);
    if ((await fs.stat(real)).isDirectory()) root = real;
  } catch {
    // The vault is gone; its backups are not.
  }
  const location = await locate(root ?? configured);
  let vaultId = root === null ? null : vaultIdentity(root);
  if (location.state !== "ready") return { configured, root, location, vaultId, store: null };
  vaultId ??= await findVaultId(location.base, configured);
  const store = vaultId === null ? null : path.join(location.base, VAULTS_FOLDER, vaultId);
  return { configured, root, location, vaultId, store };
}
