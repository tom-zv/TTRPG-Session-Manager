/**
 * The record of a change to the vault's structure: one JSON file per operation under
 * `<location>/vaults/<vaultId>/operations/`, put there by rename like a backup. It is written before
 * each step and after it, so that a new process can tell from it and from the disk what happened.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteFileMoveDTO, NoteOperationIssueDTO, NoteOperationState } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { ensureFolder, publishBytes } from "../vaultBackup/files.js";
import { BACKUP_ID, isHash, isSafePath } from "../vaultBackup/format.js";
import { errorCode } from "../vaultStore.js";

const OPERATIONS = "operations";
const VERSION = 1;

/** Sorts by time, like a backup's ID. */
const OPERATION_ID = /^\d{8}T\d{9}Z-[0-9a-f]{32}$/;
export const isOperationId = (value: string): boolean => OPERATION_ID.test(value);
export const newOperationId = (): string =>
  `${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(16).toString("hex")}`;

export interface JournalMove extends NoteFileMoveDTO {
  /** Whether the command was about to be sent, and whether Obsidian confirmed it. */
  step: "waiting" | "sent" | "confirmed";
}

/** A file as it was when the trouble was recorded, by the path it had before the change. */
export interface SeenFile {
  from: string;
  to: string;
  sha256AtFrom: string | null;
  sha256AtTo: string | null;
  /**
   * Whether **Put back** may replace these bytes. Not when somebody may have written them: after a
   * crash nobody watched the vault, so only a file whose links alone changed counts as ours.
   */
  replaceable: boolean;
}

export interface Journal {
  version: typeof VERSION;
  id: string;
  vaultId: string;
  source: string;
  destination: string;
  state: NoteOperationState;
  /** The process that runs it. */
  owner: { pid: number; started: string };
  startedAt: string;
  finishedAt: string | null;
  backupId: string;
  moves: JournalMove[];
  createFolders: string[];
  removeFolders: string[];
  mayChange: string[];
  /** The hashes before the change of the files that move or may be rewritten. */
  before: { path: string; sha256: string }[];
  /** Every file that is not as it should be or belongs to the plan; empty while there is no trouble. */
  seen: SeenFile[];
  /** With `seen`: files and folders that were not there before, and folders that were gone. Missing while that is not known. */
  added?: string[];
  missingFolders?: string[];
  linksChecked: number;
  message: string | null;
  problems: NoteOperationIssueDTO[];
}

const folderOf = (store: string) => path.join(store, OPERATIONS);
const fileOf = (store: string, id: string) => path.join(folderOf(store), `${id}.json`);

export async function writeJournal(store: string, journal: Journal): Promise<void> {
  await ensureFolder(folderOf(store));
  await publishBytes(fileOf(store, journal.id), Buffer.from(JSON.stringify(journal), "utf8"));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isPathList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isSafePath);
const isHashOrNull = (value: unknown) => value === null || isHash(value);
const STATES: readonly unknown[] = ["running", "verified", "failed", "needs-recovery", "restored", "accepted"] satisfies NoteOperationState[];

/** Only what is acted on is checked closely: paths stay in the vault and hashes are hashes. */
function isJournal(value: unknown, id: string, vaultId: string): value is Journal {
  return isRecord(value) && value.version === VERSION && value.id === id && value.vaultId === vaultId
    && STATES.includes(value.state)
    && isSafePath(value.source) && isSafePath(value.destination)
    && isRecord(value.owner) && typeof value.owner.pid === "number" && typeof value.owner.started === "string"
    && typeof value.startedAt === "string" && typeof value.backupId === "string" && BACKUP_ID.test(value.backupId)
    && Array.isArray(value.moves) && value.moves.every(move => isRecord(move) && isSafePath(move.from) && isSafePath(move.to))
    && isPathList(value.createFolders) && isPathList(value.removeFolders) && isPathList(value.mayChange)
    && Array.isArray(value.before) && value.before.every(file => isRecord(file) && isSafePath(file.path) && isHash(file.sha256))
    && Array.isArray(value.seen) && value.seen.every(file => isRecord(file) && isSafePath(file.from) && isSafePath(file.to)
      && isHashOrNull(file.sha256AtFrom) && isHashOrNull(file.sha256AtTo) && typeof file.replaceable === "boolean")
    && (value.added === undefined || isPathList(value.added)) && (value.missingFolders === undefined || isPathList(value.missingFolders))
    && typeof value.linksChecked === "number" && Array.isArray(value.problems);
}

/** Null when there is no such operation. Throws when its record cannot be trusted. */
export async function readJournal(store: string, vaultId: string, id: string): Promise<Journal | null> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(fileOf(store, id));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    value = null;
  }
  if (isJournal(value, id, vaultId)) return value;
  throw new HttpError(500, `The record of the last change to the vault is damaged (${OPERATIONS}/${id}.json in the backup folder)`);
}

/** The last operation. Only it can be unfinished, because none starts while one is. */
export async function lastJournal(store: string, vaultId: string): Promise<Journal | null> {
  let names: string[];
  try {
    names = await fs.readdir(folderOf(store));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
  const id = names.filter(name => name.endsWith(".json")).map(name => name.slice(0, -".json".length)).filter(isOperationId).sort().at(-1);
  return id === undefined ? null : readJournal(store, vaultId, id);
}

/** When a process started, which tells it from a later one with the same number. Empty where that is not known. */
async function startOf(pid: number): Promise<string> {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
  } catch {
    return "";
  }
}

export const thisProcess = async (): Promise<Journal["owner"]> => ({ pid: process.pid, started: await startOf(process.pid) });

/** Whether another process still works on this operation. */
export async function runsElsewhere({ state, owner }: Journal): Promise<boolean> {
  if (state !== "running" || owner.pid === process.pid) return false;
  try {
    process.kill(owner.pid, 0);
  } catch (err) {
    if (errorCode(err) === "ESRCH") return false;
  }
  return await startOf(owner.pid) === owner.started;
}
