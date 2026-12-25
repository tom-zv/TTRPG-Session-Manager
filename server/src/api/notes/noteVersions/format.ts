import { randomBytes } from "node:crypto";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { isHash } from "../vaultBackup/format.js";

export const VERSIONS_FOLDER = "versions";
export const LOG_FOLDER = "log";
export const RETENTION_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const OBJECT_GRACE_MS = DAY_MS;
export const AUTOSAVE_INTERVAL_MS = 5 * 60 * 1000;

export const VERSION_REASONS = ["save", "autosave", "cue", "restore", "before-change", "agent"] as const;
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
  /** Moves that were done when this was kept but had no line yet, so their lines come later. */
  movesPending?: string[];
  /** Such a move that had not reached this note: `path` is the name from before it. */
  movesAhead?: string[];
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
  /** Those of `moves` that were undone before the change was settled, after versions had been kept. */
  returned?: PathMove[];
}

const returnOf = (operationId: string) => `${operationId}/returned`;

/** What a version kept after `move` names while that has no line: the change, and its way back if it had one. */
export const stepsOf = ({ operationId, returned }: MoveRecord): string[] =>
  operationId === undefined ? [] : [operationId, ...returned?.length ? [returnOf(operationId)] : []];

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

function parseMoves(value: unknown): PathMove[] | null {
  if (!Array.isArray(value)) return null;
  const moves = value.map(parseMove);
  return moves.includes(null) ? null : moves as PathMove[];
}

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
    const moves = parseMoves(value.moves);
    const returned = value.returned === undefined ? [] : parseMoves(value.returned);
    if ("id" in value || moves === null || returned === null) return null;
    if (moves.length === 0 && operationId === undefined) return null;
    return { at: value.at, moves, ...operationId !== undefined && { operationId }, ...returned.length > 0 && { returned } };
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
    ...isStringList(value.movesAhead) && { movesAhead: value.movesAhead },
  };
}

/**
 * The versions of the note now at `notePath`, newest first. `entries` are the log's, oldest first.
 *
 * A move that could not be recorded at once has its line after versions that were kept behind it. Those
 * name it in `movesPending`, so it waits until they are passed. Example: `B.md` was `A.md`, the disk was
 * full for the move's line, and then `B.md` was saved. The log reads "A saved, B saved, A to B". The same
 * goes for a change that waits for the GM's decision, which is recorded only once that is made. A note it
 * had not moved by then names it in `movesAhead`, so its version is looked for under the older name.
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
      if (entry.operationId !== undefined && entry.returned?.length) {
        const back = entry.returned.map(({ from, to }) => ({ from: to, to: from }));
        waiting.push({ at: entry.at, moves: back, operationId: returnOf(entry.operationId) });
      }
      waiting.push(entry);
      continue;
    }
    const later: MoveRecord[] = [];
    for (const move of waiting) {
      const names = (ids: string[] | undefined) => move.operationId !== undefined && ids?.includes(move.operationId) === true;
      if (names(entry.movesPending) || names(entry.movesAhead)) later.push(move);
      else if (current !== null) current = stepBackAcrossMoves(current, move.moves);
    }
    waiting = later;
    if (current === null) return;
    let there: string | null = current;
    for (const move of later) {
      if (there !== null && entry.movesAhead?.includes(move.operationId!)) there = stepBackAcrossMoves(there, move.moves);
    }
    if (entry.path === there) yield entry;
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
