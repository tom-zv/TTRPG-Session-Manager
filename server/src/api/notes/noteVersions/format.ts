import { randomBytes } from "node:crypto";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { isHash } from "../vaultBackup/format.js";

export const VERSIONS_FOLDER = "versions";
export const LOG_FOLDER = "log";
export const RETENTION_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const OBJECT_GRACE_MS = DAY_MS;
export const AUTOSAVE_INTERVAL_MS = 5 * 60 * 1000;

export const VERSION_REASONS = ["save", "autosave", "cue", "restore", "before-change"] as const;
export type NoteVersionReason = (typeof VERSION_REASONS)[number];

/** UTC timestamp to the millisecond plus 64 bits of randomness; opaque, never a path. */
export const VERSION_ID = /^\d{8}T\d{9}Z-[0-9a-f]{16}$/;

const MAX_PATH_LENGTH = 1024;
const LOG_FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

export interface NoteVersion {
  id: string;
  at: string;
  path: string;
  reason: NoteVersionReason;
  hash: string;
  size: number;
  /** The app knew what it had written here last, and these bytes were something else. */
  outside?: true;
  /** Moves that were done when this was kept but could not be recorded yet, so their lines come later. */
  movesPending?: string[];
}

export interface PathMove {
  from: string;
  to: string;
}

export interface MoveRecord {
  at: string;
  /** Empty only with `operationId`: that change moved no note, which is decided once. */
  moves: PathMove[];
  /** The change to the vault that moved them. Only its first line counts. */
  operationId?: string;
}

export type LogEntry = NoteVersion | MoveRecord;

export const isVersionId = (value: unknown): value is string =>
  typeof value === "string" && VERSION_ID.test(value);

export const isVersionReason = (value: unknown): value is NoteVersionReason =>
  typeof value === "string" && (VERSION_REASONS as readonly string[]).includes(value);

export function isMoveRecord(entry: LogEntry): entry is MoveRecord {
  return "moves" in entry;
}

/**
 * Validates a vault-relative POSIX path for either a file or a folder (same rules as
 * `shared/domain/notes/vaultPath.ts`, without requiring `.md`).
 */
export function validateRelativePath(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return "Path must be a non-empty string";
  if (value.length > MAX_PATH_LENGTH) return `Path must be at most ${MAX_PATH_LENGTH} characters`;
  if (value.startsWith("/")) return "Path must be relative to the vault";
  if (value.includes("\\")) return "Path must not contain '\\'";
  if (value.includes("\0")) return "Path must not contain a NUL character";
  for (const segment of value.split("/")) {
    if (segment === "") return "Path must not contain an empty segment";
    if (segment === "..") return "Path must not contain '..'";
    if (segment === ".") return "Path must not contain '.'";
    if (segment.startsWith(".")) return "Path must not contain a segment that starts with '.'";
  }
  return null;
}

const stampOf = (iso: string): string => iso.replace(/[-:.]/g, "");

export function newVersionId(now: Date): string {
  return `${stampOf(now.toISOString())}-${randomBytes(8).toString("hex")}`;
}

export function utcDayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** End of the UTC day (exclusive, next day's 00:00Z) in ms, or null for non-day filenames. */
export function parseLogDayEndMs(filename: string): number | null {
  const match = LOG_FILE.exec(filename);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (
    start.getUTCFullYear() !== year ||
    start.getUTCMonth() !== month - 1 ||
    start.getUTCDate() !== day
  ) {
    return null;
  }
  return Date.UTC(year, month - 1, day + 1);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === "string" && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value));

const isByteCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string");

function parseMove(value: unknown): PathMove | null {
  if (!isRecord(value)) return null;
  if (validateRelativePath(value.from) !== null || validateRelativePath(value.to) !== null) return null;
  return { from: value.from as string, to: value.to as string };
}

/** Parses one JSONL line, returning null for blank, cut-off, malformed or invalid lines. */
export function parseLogLine(rawLine: string): LogEntry | null {
  const trimmed = rawLine.trim();
  if (trimmed === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isIsoTimestamp(value.at)) return null;

  if ("moves" in value) {
    const operationId = typeof value.operationId === "string" ? value.operationId : undefined;
    if ("id" in value || !Array.isArray(value.moves)) return null;
    if (value.moves.length === 0 && operationId === undefined) return null;
    const moves: PathMove[] = [];
    for (const item of value.moves) {
      const parsed = parseMove(item);
      if (parsed === null) return null;
      moves.push(parsed);
    }
    return { at: value.at, moves, ...operationId !== undefined && { operationId } };
  }

  if (
    !isVersionId(value.id) ||
    validateNotePath(value.path) !== null ||
    !isVersionReason(value.reason) ||
    !isHash(value.hash) ||
    !isByteCount(value.size)
  ) {
    return null;
  }
  return {
    id: value.id,
    at: value.at,
    path: value.path as string,
    reason: value.reason,
    hash: value.hash,
    size: value.size,
    ...value.outside === true && { outside: true },
    ...isStringList(value.movesPending) && { movesPending: value.movesPending },
  };
}

/**
 * The versions of the note now at `notePath`, newest first. `entries` are the log's, oldest first.
 *
 * A move that could not be recorded at once has its line after versions that were kept behind it. Those
 * name it in `movesPending`, so it waits until they are passed. Example: `B.md` was `A.md`, the disk was
 * full for the move's line, and then `B.md` was saved. The log reads "A saved, B saved, A to B".
 */
export function* historyOf(entries: readonly LogEntry[], notePath: string): Generator<NoteVersion> {
  const recorded = new Set<string>();
  const counted = entries.filter(entry => {
    if (!isMoveRecord(entry) || entry.operationId === undefined) return true;
    if (recorded.has(entry.operationId)) return false;
    recorded.add(entry.operationId);
    return true;
  });

  let current: string | null = notePath;
  /** Newest first. */
  let waiting: MoveRecord[] = [];
  for (const entry of counted.reverse()) {
    if (isMoveRecord(entry)) {
      waiting.push(entry);
      continue;
    }
    const later: MoveRecord[] = [];
    for (const move of waiting) {
      if (move.operationId !== undefined && entry.movesPending?.includes(move.operationId)) later.push(move);
      else if (current !== null) current = stepBackAcrossMoves(current, move.moves);
    }
    waiting = later;
    if (current === null) return;
    if (entry.path === current) yield entry;
  }
}

function matchPath(target: string, prefix: string): string | null {
  if (target === prefix) return "";
  if (target.startsWith(`${prefix}/`)) return target.slice(prefix.length);
  return null;
}

/**
 * Traces `current` backwards across one atomic move event. Returns the path the note had before the
 * move, or null when `current` was moved away and nothing moved into its place (so a new note at
 * `current` does not inherit the old note's history).
 */
export function stepBackAcrossMoves(current: string, moves: readonly PathMove[]): string | null {
  let matchedTo: { from: string; rest: string; len: number } | null = null;
  for (const move of moves) {
    if (move.from === move.to) continue;
    const rest = matchPath(current, move.to);
    if (rest !== null && (matchedTo === null || move.to.length > matchedTo.len)) {
      matchedTo = { from: move.from, rest, len: move.to.length };
    }
  }
  if (matchedTo !== null) return `${matchedTo.from}${matchedTo.rest}`;

  for (const move of moves) {
    if (move.from === move.to) continue;
    if (matchPath(current, move.from) !== null) return null;
  }
  return current;
}
