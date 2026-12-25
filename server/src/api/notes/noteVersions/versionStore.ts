import nodeFs from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { VAULT_UNAVAILABLE, errorCode } from "../vaultStore.js";
import {
  READ_FLAGS,
  TEMP_NAME,
  chunksOf,
  ensureFolder,
  flushFolder,
  publishBytes,
} from "../vaultBackup/files.js";
import { OBJECTS, isHash, sha256Of } from "../vaultBackup/format.js";
import {
  LOCATION_UNSET,
  VAULTS_FOLDER,
  resolveBackupContext,
  type BackupContext,
} from "../vaultBackup/location.js";
import { checkObject, objectPath } from "../vaultBackup/objects.js";
import {
  AUTOSAVE_INTERVAL_MS,
  DAY_MS,
  LOG_FOLDER,
  OBJECT_GRACE_MS,
  RETENTION_DAYS,
  VERSIONS_FOLDER,
  isMoveRecord,
  isVersionId,
  historyOf,
  isVersionReason,
  newVersionId,
  parseLogDayEndMs,
  parseLogLine,
  stepsOf,
  utcDayOf,
  validateRelativePath,
  type LogEntry,
  type MoveRecord,
  type NoteVersion,
  type NoteVersionReason,
  type PathMove,
} from "./format.js";

export type { MoveRecord, NoteVersion, NoteVersionReason, PathMove } from "./format.js";

const APPEND_FLAGS =
  nodeFs.constants.O_RDWR |
  nodeFs.constants.O_CREAT |
  nodeFs.constants.O_APPEND |
  (nodeFs.constants.O_NOFOLLOW ?? 0);

const ANY_HASH = /[0-9a-f]{64}/g;
const SHELF_NAME = /^[0-9a-f]{2}$/;
const BAD_OBJECT = new Set(["EIO", "ELOOP", "ENXIO", "EISDIR", "EINVAL"]);

export type VersionPlace =
  | { state: "unset"; reason?: string }
  | { state: "unusable"; reason: string }
  | { state: "ready"; base: string; vaultId: string };

export interface UnavailableResult {
  status: "unavailable";
  state: "unset" | "unusable";
  reason: string;
}

export interface KeepVersionInput {
  path: string;
  bytes: Buffer;
  reason: NoteVersionReason;
  replacedAppText: boolean;
  /** The app knows that somebody else wrote these bytes. */
  outside?: boolean;
  /** Finished moves whose lines could not be written yet, oldest first. */
  unrecorded?: readonly MoveRecord[];
  /** A move of the vault that is not settled, and whether it had reached this note. */
  unsettled?: { operationId: string; isDone: boolean };
  now?: Date;
}

export type KeepVersionResult =
  | { status: "kept"; version: NoteVersion }
  | { status: "skipped"; why: "unchanged" | "autosave-interval"; latestId: string }
  | UnavailableResult;

export type RecordMovesResult =
  | { status: "recorded"; at: string; count: number }
  | { status: "skipped" }
  | UnavailableResult;

export type ListVersionsResult =
  | { status: "ok"; versions: NoteVersion[] }
  | UnavailableResult;

export type ReadVersionResult =
  | { status: "ok"; bytes: Buffer; version: NoteVersion }
  | { status: "invalid-id" }
  | { status: "not-found" }
  | { status: "missing"; version: NoteVersion }
  | { status: "damaged"; version: NoteVersion }
  | UnavailableResult;

export type CleanUpResult =
  | { status: "ok"; removedLogFiles: number; removedObjects: number; objectsSkipped: boolean }
  | UnavailableResult;

export function versionPlaceFromContext(context: BackupContext): VersionPlace {
  if (context.location.state === "unset") return { state: "unset", reason: LOCATION_UNSET };
  if (context.location.state === "unusable") return { state: "unusable", reason: context.location.reason };
  if (context.vaultId === null) return { state: "unusable", reason: VAULT_UNAVAILABLE };
  return { state: "ready", base: context.location.base, vaultId: context.vaultId };
}

export async function resolveVersionPlace(): Promise<VersionPlace> {
  return versionPlaceFromContext(await resolveBackupContext());
}

type ResolvedDir =
  | { ok: true; base: string; vaultId: string; versionsDir: string }
  | { ok: false; unavailable: UnavailableResult };

const unavailable = (state: "unset" | "unusable", reason: string): ResolvedDir => ({
  ok: false,
  unavailable: { status: "unavailable", state, reason },
});

const isRegularDir = (stats: nodeFs.Stats | null): stats is nodeFs.Stats =>
  stats !== null && !stats.isSymbolicLink() && stats.isDirectory();

const isRegularFile = (stats: nodeFs.Stats | null): stats is nodeFs.Stats =>
  stats !== null && !stats.isSymbolicLink() && stats.isFile();

async function lstatOrNull(abs: string): Promise<nodeFs.Stats | null> {
  try {
    return await fs.lstat(abs);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

/** Verifies every existing segment below `root` is a regular directory, never a symlink. */
async function checkRegularDirChain(root: string, segments: readonly string[]): Promise<boolean> {
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stats = await lstatOrNull(current);
    if (stats === null) return true;
    if (!isRegularDir(stats)) return false;
  }
  return true;
}

/** Validates `place` against the disk without ever creating the backup folder itself. */
async function resolveVersionsDir(place: VersionPlace): Promise<ResolvedDir> {
  if (place.state === "unset") return unavailable("unset", place.reason ?? LOCATION_UNSET);
  if (place.state === "unusable") return unavailable("unusable", place.reason);
  if (!path.isAbsolute(place.base)) {
    return unavailable("unusable", "The backup folder must be set as an absolute path");
  }
  if (!isHash(place.vaultId)) return unavailable("unusable", "The vault identity is not valid");

  try {
    if (!(await fs.stat(place.base)).isDirectory()) {
      return unavailable("unusable", "The backup location is not a folder");
    }
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return unavailable(
        "unusable",
        "The backup folder cannot be found. If it is on another drive, connect the drive",
      );
    }
    throw err;
  }

  const base = await fs.realpath(place.base);
  if (!(await checkRegularDirChain(base, [VAULTS_FOLDER, place.vaultId, VERSIONS_FOLDER]))) {
    return unavailable("unusable", "The version store path is not a regular folder");
  }
  return {
    ok: true,
    base,
    vaultId: place.vaultId,
    versionsDir: path.join(base, VAULTS_FOLDER, place.vaultId, VERSIONS_FOLDER),
  };
}

async function ensureRegularFolder(abs: string): Promise<void> {
  const existing = await lstatOrNull(abs);
  if (existing !== null) {
    if (!isRegularDir(existing)) throw new Error(`Refusing non-directory at ${abs}`);
    return;
  }
  await ensureFolder(abs);
  if (!isRegularDir(await lstatOrNull(abs))) throw new Error(`Refusing non-directory at ${abs}`);
}

async function prepareStoreFolders(base: string, vaultId: string, hash?: string): Promise<string> {
  const vaults = path.join(base, VAULTS_FOLDER);
  const vaultStore = path.join(vaults, vaultId);
  const versionsDir = path.join(vaultStore, VERSIONS_FOLDER);
  const folders = [
    vaults,
    vaultStore,
    versionsDir,
    path.join(versionsDir, LOG_FOLDER),
    path.join(versionsDir, OBJECTS),
  ];
  if (hash !== undefined) folders.push(path.join(versionsDir, OBJECTS, hash.slice(0, 2)));
  for (const folder of folders) await ensureRegularFolder(folder);
  return versionsDir;
}

async function readHandleBytes(handle: fs.FileHandle): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of chunksOf(handle)) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readLogText(filePath: string): Promise<string> {
  const handle = await fs.open(filePath, READ_FLAGS);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Version log is not a regular file: ${filePath}`);
    return (await readHandleBytes(handle)).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Valid UTC day log filenames sorted oldest first. Empty when `log/` does not exist yet. */
async function listLogDayFiles(versionsDir: string): Promise<string[]> {
  const logDir = path.join(versionsDir, LOG_FOLDER);
  const stats = await lstatOrNull(logDir);
  if (stats === null) return [];
  if (!isRegularDir(stats)) throw new Error(`Version log directory is not a regular folder: ${logDir}`);
  const entries = await fs.readdir(logDir, { withFileTypes: true });
  return entries
    .filter(entry => !entry.isSymbolicLink() && entry.isFile() && parseLogDayEndMs(entry.name) !== null)
    .map(entry => entry.name)
    .sort();
}

/** Every line that can be understood, oldest first. */
async function readLog(versionsDir: string): Promise<LogEntry[]> {
  const entries: LogEntry[] = [];
  for (const filename of await listLogDayFiles(versionsDir)) {
    let text: string;
    try {
      text = await readLogText(path.join(versionsDir, LOG_FOLDER, filename));
    } catch (err) {
      // A concurrent cleanUp may have just removed an expired day file.
      if (errorCode(err) === "ENOENT") continue;
      throw err;
    }
    for (const line of text.split("\n")) {
      const entry = parseLogLine(line);
      if (entry !== null) entries.push(entry);
    }
  }
  return entries;
}

/** The newest version of a note, or undefined, also when the log cannot be read: then more is kept, never less. */
async function newestVersion(versionsDir: string, input: KeepVersionInput): Promise<NoteVersion | undefined> {
  try {
    const entries = [...await readLog(versionsDir), ...input.unrecorded ?? []];
    return historyOf(entries, input.path).next().value ?? undefined;
  } catch (err) {
    console.error("Notes: the version log could not be read.", err);
    return undefined;
  }
}

export interface KnownOperations {
  /** The changes to the vault whose moves have a line already. */
  recorded: Set<string>;
  /** Per change, the paths of the versions kept after it without a line of it. */
  keptAfter: Map<string, Set<string>>;
}

export async function knownOperations(place: VersionPlace): Promise<KnownOperations> {
  const resolved = await resolveVersionsDir(place);
  const known: KnownOperations = { recorded: new Set(), keptAfter: new Map() };
  for (const entry of resolved.ok ? await readLog(resolved.versionsDir) : []) {
    if (isMoveRecord(entry)) {
      if (entry.operationId !== undefined) known.recorded.add(entry.operationId);
      continue;
    }
    for (const id of entry.movesPending ?? []) known.keptAfter.set(id, (known.keptAfter.get(id) ?? new Set()).add(entry.path));
  }
  return known;
}

async function appendLogLine(logDir: string, filename: string, record: LogEntry): Promise<void> {
  const handle = await fs.open(path.join(logDir, filename), APPEND_FLAGS);
  let created = false;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error(`Version log is not a regular file: ${filename}`);
    created = stats.size === 0;
    let prefix = "";
    if (stats.size > 0) {
      const tail = Buffer.alloc(1);
      const { bytesRead } = await handle.read(tail, 0, 1, stats.size - 1);
      if (bytesRead === 1 && tail[0] !== 0x0a) prefix = "\n";
    }
    const payload = Buffer.from(`${prefix}${JSON.stringify(record)}\n`, "utf8");
    let offset = 0;
    while (offset < payload.length) {
      const { bytesWritten } = await handle.write(payload, offset, payload.length - offset, null);
      if (bytesWritten === 0) throw new Error("Short write to version log");
      offset += bytesWritten;
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (created) await flushFolder(logDir);
}

/**
 * Refreshes an existing regular object's mtime forward before reuse so a concurrent `cleanUp`
 * cannot reap it. Returns false when the object must be written fresh.
 */
async function touchExistingObject(target: string, now: Date): Promise<boolean> {
  const stats = await lstatOrNull(target);
  if (stats === null) return false;
  if (stats.isSymbolicLink()) throw new Error(`Refusing symlink at version object ${target}`);
  if (!stats.isFile()) return false;
  if (stats.mtimeMs < now.getTime()) {
    try {
      await fs.utimes(target, now, now);
    } catch (err) {
      if (errorCode(err) === "ENOENT") return false;
      throw err;
    }
  }
  return true;
}

async function storeVerifiedObject(
  versionsDir: string,
  hash: string,
  bytes: Buffer,
  now: Date,
  explicitNow: boolean,
): Promise<void> {
  const target = objectPath(versionsDir, hash);
  const touched = await touchExistingObject(target, now);
  if (touched && (await checkObject(versionsDir, { sha256: hash, size: bytes.length }, true)) === "good") {
    return;
  }
  await publishBytes(target, bytes);
  if (explicitNow) await fs.utimes(target, now, now);
}

function assertNotePath(notePath: string): void {
  const error = validateNotePath(notePath);
  if (error !== null) throw new ValidationError(error);
}

export async function keepVersion(
  place: VersionPlace,
  input: KeepVersionInput,
): Promise<KeepVersionResult> {
  assertNotePath(input.path);
  if (!isVersionReason(input.reason)) {
    throw new ValidationError(`Unknown version reason: ${String(input.reason)}`);
  }

  const resolved = await resolveVersionsDir(place);
  if (!resolved.ok) return resolved.unavailable;

  const now = input.now ?? new Date();
  const hash = sha256Of(input.bytes);
  const size = input.bytes.length;

  const latest = await newestVersion(resolved.versionsDir, input);
  if (latest !== undefined) {
    if (latest.hash === hash && latest.size === size) {
      return { status: "skipped", why: "unchanged", latestId: latest.id };
    }
    if (input.reason === "autosave" && input.replacedAppText) {
      const age = now.getTime() - Date.parse(latest.at);
      if (age >= 0 && age < AUTOSAVE_INTERVAL_MS) {
        return { status: "skipped", why: "autosave-interval", latestId: latest.id };
      }
    }
  }

  const versionsDir = await prepareStoreFolders(resolved.base, resolved.vaultId, hash);
  await storeVerifiedObject(versionsDir, hash, input.bytes, now, input.now !== undefined);

  const { unsettled } = input;
  const movesPending = [...(input.unrecorded ?? []).flatMap(stepsOf), ...unsettled?.isDone ? [unsettled.operationId] : []];
  const version: NoteVersion = {
    id: newVersionId(now),
    at: now.toISOString(),
    path: input.path,
    reason: input.reason,
    hash,
    size,
    ...input.outside && { outside: true },
    ...movesPending.length > 0 && { movesPending },
    ...unsettled && !unsettled.isDone && { movesAhead: [unsettled.operationId] },
  };
  await appendLogLine(path.join(versionsDir, LOG_FOLDER), `${utcDayOf(now)}.jsonl`, version);
  return { status: "kept", version };
}

export async function recordMoves(
  place: VersionPlace,
  moves: readonly PathMove[],
  now = new Date(),
  operationId?: string,
  returned: readonly PathMove[] = [],
): Promise<RecordMovesResult> {
  const cleaned: PathMove[] = [];
  for (const move of moves) {
    const fromErr = validateRelativePath(move.from);
    if (fromErr !== null) throw new ValidationError(`Invalid move source: ${fromErr}`);
    const toErr = validateRelativePath(move.to);
    if (toErr !== null) throw new ValidationError(`Invalid move destination: ${toErr}`);
    if (move.from !== move.to) cleaned.push({ from: move.from, to: move.to });
  }

  const resolved = await resolveVersionsDir(place);
  if (!resolved.ok) return resolved.unavailable;
  if (cleaned.length === 0 && operationId === undefined) return { status: "skipped" };

  const versionsDir = await prepareStoreFolders(resolved.base, resolved.vaultId);
  const at = now.toISOString();
  await appendLogLine(path.join(versionsDir, LOG_FOLDER), `${utcDayOf(now)}.jsonl`, {
    at,
    moves: cleaned,
    ...operationId !== undefined && { operationId },
    ...returned.length > 0 && { returned: [...returned] },
  });
  return { status: "recorded", at, count: cleaned.length };
}

export async function listVersions(
  place: VersionPlace,
  notePath: string,
  unrecorded: readonly MoveRecord[] = [],
): Promise<ListVersionsResult> {
  assertNotePath(notePath);
  const resolved = await resolveVersionsDir(place);
  if (!resolved.ok) return resolved.unavailable;
  return { status: "ok", versions: [...historyOf([...await readLog(resolved.versionsDir), ...unrecorded], notePath)] };
}

export async function readVersion(
  place: VersionPlace,
  notePath: string,
  id: string,
  unrecorded: readonly MoveRecord[] = [],
): Promise<ReadVersionResult> {
  assertNotePath(notePath);
  if (!isVersionId(id)) return { status: "invalid-id" };

  const resolved = await resolveVersionsDir(place);
  if (!resolved.ok) return resolved.unavailable;

  const history = [...historyOf([...await readLog(resolved.versionsDir), ...unrecorded], notePath)];
  const version = history.find(known => known.id === id);
  if (version === undefined) return { status: "not-found" };

  if (!(await checkRegularDirChain(resolved.versionsDir, [OBJECTS, version.hash.slice(0, 2)]))) {
    return { status: "damaged", version };
  }

  let handle: fs.FileHandle;
  try {
    handle = await fs.open(objectPath(resolved.versionsDir, version.hash), READ_FLAGS);
  } catch (err) {
    const code = errorCode(err) ?? "";
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing", version };
    if (BAD_OBJECT.has(code)) return { status: "damaged", version };
    throw err;
  }

  try {
    if (!(await handle.stat()).isFile()) return { status: "damaged", version };
    const bytes = await readHandleBytes(handle);
    if (bytes.length !== version.size || sha256Of(bytes) !== version.hash) {
      return { status: "damaged", version };
    }
    return { status: "ok", bytes, version };
  } catch (err) {
    if (BAD_OBJECT.has(errorCode(err) ?? "")) return { status: "damaged", version };
    throw err;
  } finally {
    await handle.close();
  }
}

async function unlinkIfPresent(abs: string): Promise<boolean> {
  try {
    await fs.unlink(abs);
    return true;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
}

async function cleanLogsAndCollectHashes(
  versionsDir: string,
  cutoffMs: number,
): Promise<{ removedLogFiles: number; referenced: Set<string>; objectsSkipped: boolean }> {
  const logDir = path.join(versionsDir, LOG_FOLDER);
  const referenced = new Set<string>();
  let removedLogFiles = 0;

  let logStats: nodeFs.Stats | null;
  try {
    logStats = await lstatOrNull(logDir);
  } catch {
    return { removedLogFiles: 0, referenced, objectsSkipped: true };
  }
  if (logStats === null) return { removedLogFiles: 0, referenced, objectsSkipped: false };
  if (!isRegularDir(logStats)) return { removedLogFiles: 0, referenced, objectsSkipped: true };

  let entries: nodeFs.Dirent[];
  try {
    entries = await fs.readdir(logDir, { withFileTypes: true });
  } catch {
    return { removedLogFiles: 0, referenced, objectsSkipped: true };
  }

  const remaining: string[] = [];
  let objectsSkipped = false;
  for (const entry of entries) {
    const dayEndMs = parseLogDayEndMs(entry.name);
    if (dayEndMs === null) {
      if (entry.name.endsWith(".jsonl")) objectsSkipped = true;
      continue;
    }
    if (entry.isSymbolicLink() || !entry.isFile()) {
      objectsSkipped = true;
      continue;
    }
    if (dayEndMs <= cutoffMs) {
      if (await unlinkIfPresent(path.join(logDir, entry.name))) removedLogFiles++;
    } else {
      remaining.push(entry.name);
    }
  }
  if (removedLogFiles > 0) await flushFolder(logDir);
  if (objectsSkipped) return { removedLogFiles, referenced, objectsSkipped: true };

  for (const filename of remaining) {
    try {
      // From the raw text: a line this server cannot read, cut off or written by a newer one, still keeps its object.
      for (const [hash] of (await readLogText(path.join(logDir, filename))).matchAll(ANY_HASH)) referenced.add(hash);
    } catch {
      return { removedLogFiles, referenced, objectsSkipped: true };
    }
  }
  return { removedLogFiles, referenced, objectsSkipped: false };
}

async function cleanObjects(
  versionsDir: string,
  referenced: ReadonlySet<string>,
  nowMs: number,
): Promise<number> {
  const objectsDir = path.join(versionsDir, OBJECTS);
  if (!isRegularDir(await lstatOrNull(objectsDir))) return 0;

  let removedObjects = 0;
  for (const shelf of await fs.readdir(objectsDir, { withFileTypes: true })) {
    if (!SHELF_NAME.test(shelf.name) || shelf.isSymbolicLink() || !shelf.isDirectory()) continue;
    const shelfDir = path.join(objectsDir, shelf.name);
    if (!isRegularDir(await lstatOrNull(shelfDir))) continue;

    let shelfChanged = false;
    for (const item of await fs.readdir(shelfDir, { withFileTypes: true })) {
      if (item.isSymbolicLink() || !item.isFile()) continue;
      const isObjectFile = isHash(item.name) && item.name.startsWith(shelf.name);
      const isTempFile = TEMP_NAME.test(item.name);
      if ((!isObjectFile && !isTempFile) || (isObjectFile && referenced.has(item.name))) continue;

      const itemPath = path.join(shelfDir, item.name);
      const itemStats = await lstatOrNull(itemPath);
      if (!isRegularFile(itemStats) || nowMs - itemStats.mtimeMs <= OBJECT_GRACE_MS) continue;

      if (await unlinkIfPresent(itemPath)) {
        shelfChanged = true;
        if (isObjectFile) removedObjects++;
      }
    }
    if (shelfChanged) await flushFolder(shelfDir);
  }
  return removedObjects;
}

export async function cleanUp(place: VersionPlace, now = new Date()): Promise<CleanUpResult> {
  const resolved = await resolveVersionsDir(place);
  if (!resolved.ok) return resolved.unavailable;

  const versionsStats = await lstatOrNull(resolved.versionsDir);
  if (versionsStats === null) {
    return { status: "ok", removedLogFiles: 0, removedObjects: 0, objectsSkipped: false };
  }
  if (!isRegularDir(versionsStats)) {
    return {
      status: "unavailable",
      state: "unusable",
      reason: "The version store path is not a regular folder",
    };
  }

  const { removedLogFiles, referenced, objectsSkipped } = await cleanLogsAndCollectHashes(
    resolved.versionsDir,
    now.getTime() - RETENTION_DAYS * DAY_MS,
  );
  const removedObjects = objectsSkipped
    ? 0
    : await cleanObjects(resolved.versionsDir, referenced, now.getTime());

  return { status: "ok", removedLogFiles, removedObjects, objectsSkipped };
}
