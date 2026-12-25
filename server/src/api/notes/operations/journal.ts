/**
 * The record of a change to the vault's structure: one JSON file per operation under
 * `<location>/vaults/<vaultId>/operations/`, put there by rename like a backup. It is written before
 * each step and after it, so that a new process can tell from it and from the disk what happened.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteFileMoveDTO, NoteMover, NoteOperationIssueDTO, NoteOperationState } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { ensureFolder, publishBytes } from "../vaultBackup/files.js";
import { BACKUP_ID, isHash, isInventoryFile, isSafePath, type InventoryFile } from "../vaultBackup/format.js";
import { errorCode } from "../vaultStore.js";

const OPERATIONS = "operations";
const VERSION = 1;

/** Sorts by time, like a backup's ID. */
const OPERATION_ID = /^\d{8}T\d{9}Z-[0-9a-f]{32}$/;
export const isOperationId = (value: string): boolean => OPERATION_ID.test(value);
/** Sorts after the operation `last`, also when the clock was set back since. */
export function newOperationId(last?: string): string {
  const stamp = (time: number) => new Date(time).toISOString().replace(/[-:.]/g, "");
  let time = stamp(Date.now());
  if (last !== undefined && time <= last.slice(0, time.length)) {
    const [, year, month, day, hour, minute, second, ms] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})/.exec(last)!;
    time = stamp(Date.UTC(+year!, +month! - 1, +day!, +hour!, +minute!, +second!, +ms! + 1));
  }
  return `${time}-${randomBytes(16).toString("hex")}`;
}

export interface JournalMove extends NoteFileMoveDTO {
  /** Whether the file was about to be moved, and whether that was confirmed: by Obsidian, or because the app did it. */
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

interface JournalBase {
  version: typeof VERSION;
  id: string;
  vaultId: string;
  state: NoteOperationState;
  /** The process that runs it. */
  owner: { pid: number; started: string };
  startedAt: string;
  finishedAt: string | null;
  backupId: string;
  linksChecked: number;
  message: string | null;
  problems: NoteOperationIssueDTO[];
}

export interface MoveJournal extends JournalBase {
  /** Records from before there was a trash have no kind. Reading one adds it. */
  kind: "move";
  /**
   * Who carries it out. The whole operation follows the rules of that one, whatever the setting says later.
   * Records from before there was a choice have none. Reading one adds "obsidian".
   */
  mover: NoteMover;
  source: string;
  destination: string;
  moves: JournalMove[];
  createFolders: string[];
  removeFolders: string[];
  mayChange: string[];
  /** What the app writes: the hash each file whose links change ends with, by its old path. Only with `mover` "app". */
  after?: { path: string; sha256: string }[];
  /** The hashes before the change of the files that move or may be rewritten. */
  before: { path: string; sha256: string }[];
  /** Every file that is not as it should be or belongs to the plan; empty while there is no trouble. */
  seen: SeenFile[];
  /** With `seen`: files and folders that were not there before, and folders that were gone. Missing while that is not known. */
  added?: string[];
  missingFolders?: string[];
}

/** Files that leave the vault or come back. Their bytes are in the store before the record is written. */
interface EntriesJournal extends JournalBase {
  /** The trash records that belong to it. Never empty. */
  entries: { id: string; path: string }[];
}

export interface TrashJournal extends EntriesJournal {
  kind: "trash";
  files: InventoryFile[];
  /** Deepest first. */
  removeFolders: string[];
  /** The files and folders that were seen missing. What is at such a path later was put there by somebody. */
  gone: string[];
}

export interface RestoreJournal extends EntriesJournal {
  kind: "restore";
  /** The files that were not there and are written. */
  files: InventoryFile[];
  /** The other files of the entry. This operation never touches them. */
  alreadyThere: InventoryFile[];
  /** A folder before what it holds. */
  createFolders: string[];
}

export type Journal = MoveJournal | TrashJournal | RestoreJournal;

const folderOf = (store: string) => path.join(store, OPERATIONS);
const fileOf = (store: string, id: string) => path.join(folderOf(store), `${id}.json`);

export async function writeJournal(store: string, journal: Journal): Promise<void> {
  await ensureFolder(folderOf(store));
  await publishBytes(fileOf(store, journal.id), Buffer.from(JSON.stringify(journal), "utf8"));
}

/** Records that the operation reached `change.state`; anything but trouble ends it. */
export async function closeJournal<J extends Journal>(store: string, journal: J, change: Partial<J>): Promise<void> {
  Object.assign(journal, change, { finishedAt: change.state === "needs-recovery" ? null : new Date().toISOString() });
  await writeJournal(store, journal);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isPathList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isSafePath);
const isHashOrNull = (value: unknown) => value === null || isHash(value);
const STATES: readonly unknown[] = ["running", "verified", "failed", "needs-recovery", "restored", "accepted"] satisfies NoteOperationState[];

const isFileList = (value: unknown): value is InventoryFile[] => Array.isArray(value) && value.every(isInventoryFile);

const isHashList = (value: unknown): boolean =>
  Array.isArray(value) && value.every(file => isRecord(file) && isSafePath(file.path) && isHash(file.sha256));

const isMove = (value: Record<string, unknown>): boolean =>
  (value.mover === "app" ? isHashList(value.after) : value.mover === undefined || value.mover === "obsidian")
  &&   isSafePath(value.source) && isSafePath(value.destination)
  && Array.isArray(value.moves) && value.moves.every(move => isRecord(move) && isSafePath(move.from) && isSafePath(move.to))
  && isPathList(value.createFolders) && isPathList(value.removeFolders) && isPathList(value.mayChange)
  && isHashList(value.before)
  && Array.isArray(value.seen) && value.seen.every(file => isRecord(file) && isSafePath(file.from) && isSafePath(file.to)
    && isHashOrNull(file.sha256AtFrom) && isHashOrNull(file.sha256AtTo) && typeof file.replaceable === "boolean")
  && (value.added === undefined || isPathList(value.added)) && (value.missingFolders === undefined || isPathList(value.missingFolders));

const hasEntries = ({ entries }: Record<string, unknown>): boolean =>
  Array.isArray(entries) && entries.length > 0
  && entries.every(entry => isRecord(entry) && typeof entry.id === "string" && isOperationId(entry.id) && isSafePath(entry.path));

function isOfKind(value: Record<string, unknown>): boolean {
  switch (value.kind) {
    case undefined:
    case "move": return isMove(value);
    case "trash": return hasEntries(value) && isFileList(value.files) && isPathList(value.removeFolders) && isPathList(value.gone);
    case "restore": return hasEntries(value) && isFileList(value.files) && isFileList(value.alreadyThere) && isPathList(value.createFolders);
    default: return false;
  }
}

/** Only what is acted on is checked closely: paths stay in the vault and hashes are hashes. */
function isJournal(value: unknown, id: string, vaultId: string): value is Journal {
  return isRecord(value) && value.version === VERSION && value.id === id && value.vaultId === vaultId
    && STATES.includes(value.state)
    && isRecord(value.owner) && typeof value.owner.pid === "number" && typeof value.owner.started === "string"
    && typeof value.startedAt === "string" && typeof value.backupId === "string" && BACKUP_ID.test(value.backupId)
    && typeof value.linksChecked === "number" && Array.isArray(value.problems) && isOfKind(value);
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
  if (isJournal(value, id, vaultId)) {
    const kind = value.kind ?? "move";
    return { ...value, kind, ...kind === "move" && { mover: (value as MoveJournal).mover ?? "obsidian" } } as Journal;
  }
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
