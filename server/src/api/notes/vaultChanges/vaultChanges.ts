/**
 * Notices changes in the vault made outside this app (Obsidian, a sync tool). There is no file
 * watcher: the vault may sit on a Windows drive under WSL, where no events arrive. Files are listed
 * and `stat`ed, never opened, and what was seen last is kept in memory only.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MAX_OPEN_NOTES, type NoteChangesDTO } from "shared/DTO/notes/types.js";
import {
  validateServedPath,
  validateNotePath,
} from "shared/domain/notes/vaultPath.js";
import { HttpError } from "src/api/HttpErrors.js";
import { isStructureChanging } from "../vaultQueue.js";
import { VAULT_UNAVAILABLE, errorCode, vaultIdentity, vaultRoot } from "../vaultStore.js";

export interface CheckRequest {
  cursor?: unknown;
  /** Paths of the notes the GM has open; at most the first MAX_OPEN_NOTES are looked at. */
  open?: readonly unknown[];
}

/** Everything that is outside the vault, so that tests need neither waiting nor mocks. */
export interface CheckEnvironment {
  /** Milliseconds of a clock that never goes back. */
  now?: () => number;
  /** Files are being moved: nothing is looked at meanwhile. */
  isMoving?: () => boolean;
}

export const MAX_KEPT_CHANGES = 2000;
export const MIN_LOOK_GAP_MS = 5000;
/** A look the computer slept through seems to have taken hours. */
export const MAX_LOOK_GAP_MS = 5 * 60_000;
/** Some tools delete a file and write it again: a missing note is looked at twice, this far apart. */
const GONE_AGAIN_MS = 150;
const STAT_AT_ONCE = 32;

export type Entry =
  | { kind: "folder" }
  | { kind: "file"; mtimeNs: bigint; ctimeNs: bigint; size: bigint; ino: bigint; isLink: boolean };
const FOLDER: Entry = { kind: "folder" };

// ctime is kept beside mtime: a tool that restores the old mtime still moves it.
export function sameEntry(a: Entry | undefined, b: Entry | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind === "folder" || b.kind === "folder") return a.kind === b.kind;
  return a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size && a.ino === b.ino;
}

interface VaultState {
  vaultId: string;
  /** Null until the first full look is done. */
  snapshot: Map<string, Entry> | null;
  /** The number of the last look that found something. */
  seq: number;
  /** A cursor older than this has lost changes. */
  floor: number;
  /** What each change replaced, so that the answer can say what is true now against the cursor. */
  log: { seq: number; path: string; before: Entry | undefined }[];
  lastLookEnd: number;
  minGap: number;
  inflight: Promise<void> | undefined;
  /** Paths whose entry an open-note check refreshed while a full look was running. */
  touched: Set<string> | undefined;
}

/** One per server process: a cursor from an earlier run must not be believed. */
const PROCESS_ID = randomBytes(6).toString("hex");
let current: VaultState | undefined;
/** Counts for all vaults, so that no cursor of an earlier state of a vault fits into a later one. */
let lastSeq = 0;

function stateFor(vaultId: string): VaultState {
  if (current?.vaultId !== vaultId) {
    current = {
      vaultId, snapshot: null, seq: 0, floor: 0, log: [], lastLookEnd: 0, minGap: MIN_LOOK_GAP_MS,
      inflight: undefined, touched: undefined,
    };
  }
  return current;
}

function parseCursor(cursor: unknown, vaultId: string): number | null {
  if (typeof cursor !== "string") return null;
  const parts = cursor.split(":");
  if (parts.length !== 3 || parts[0] !== PROCESS_ID || parts[1] !== vaultId) return null;
  if (!/^\d{1,15}$/.test(parts[2]!)) return null;
  return Number(parts[2]);
}

const makeCursor = (state: VaultState): string => `${PROCESS_ID}:${state.vaultId}:${state.seq}`;

/** At most `limit` calls run at once; a finished one hands its place straight to the next. */
function limiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resume) => waiting.push(resume));
    else active++;
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

const GONE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

function isVisibleTarget(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep).every((segment) => !segment.startsWith("."))
  );
}

/** "gone": not a visible file (any more). "unreadable": unknown, so the old entry stays. */
export async function statFile(root: string, abs: string, isLink: boolean): Promise<Entry | "gone" | "unreadable"> {
  try {
    // A link counts by its target, when that is a visible file inside the vault.
    if (isLink && !isVisibleTarget(root, await fs.realpath(abs))) return "gone";
    const stats = await fs.stat(abs, { bigint: true });
    if (!stats.isFile()) return "gone";
    return { kind: "file", mtimeNs: stats.mtimeNs, ctimeNs: stats.ctimeNs, size: stats.size, ino: stats.ino, isLink };
  } catch (err) {
    return GONE.has(errorCode(err) ?? "") ? "gone" : "unreadable";
  }
}

/** When the whole vault went away, no file in it is gone. */
async function assertListable(root: string): Promise<void> {
  try {
    await fs.readdir(root);
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }
}

interface Walked {
  found: Map<string, Entry>;
  /** What is there but could not be looked at. What was known of it is in `found`. */
  unread: string[];
  /** A move was running at some point of the look. */
  moved: boolean;
}

/** The visible notes, images, PDFs and folders, as the note list sees them. */
export async function walkVault(
  root: string,
  previous: ReadonlyMap<string, Entry>,
  isMoving: () => boolean = isStructureChanging,
): Promise<Walked> {
  const limit = limiter(STAT_AT_ONCE);
  const walked: Walked = { found: new Map(), unread: [], moved: false };

  // Whatever is not seen keeps what was known: a failed read must never look like a removal.
  const keep = (prefix: string): void => {
    for (const [known, entry] of previous) {
      if (known === prefix || known.startsWith(prefix + "/")) walked.found.set(known, entry);
    }
  };

  let sawGoneLink = false;
  const walk = async (abs: string, rel: string): Promise<void> => {
    if (isMoving()) walked.moved = true;
    let entries;
    try {
      entries = await limit(() => fs.readdir(abs, { withFileTypes: true }));
    } catch (err) {
      if (rel === "") throw new HttpError(503, VAULT_UNAVAILABLE);
      if (!GONE.has(errorCode(err) ?? "")) walked.unread.push(rel);
      keep(rel);
      return;
    }
    await Promise.all(
      entries.map(async (dirent) => {
        if (dirent.name.startsWith(".")) return;
        const childRel = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
        const childAbs = path.join(abs, dirent.name);
        if (dirent.isDirectory()) {
          walked.found.set(childRel, FOLDER);
          await walk(childAbs, childRel);
          return;
        }
        const isNote = dirent.name.endsWith(".md");
        if (isNote ? validateNotePath(childRel) : validateServedPath(childRel)) return;
        if (!dirent.isFile() && !dirent.isSymbolicLink()) return;
        const entry = await limit(() => statFile(root, childAbs, dirent.isSymbolicLink()));
        if (typeof entry === "object") walked.found.set(childRel, entry);
        // A link that points nowhere visible is simply not listed, as in the note list.
        else if (entry === "gone" && dirent.isSymbolicLink()) sawGoneLink = true;
        else {
          if (entry === "unreadable") walked.unread.push(childRel);
          const old = previous.get(childRel);
          if (old) walked.found.set(childRel, old);
        }
      }),
    );
  };

  await walk(root, "");
  if (sawGoneLink) await assertListable(root);
  if (isMoving()) walked.moved = true;
  return walked;
}

/** Records what differs: `next` holds the new entry of each path, undefined for a removed one. */
function commit(state: VaultState, next: ReadonlyMap<string, Entry | undefined>): void {
  const snapshot = state.snapshot!;
  const differing: { path: string; before: Entry | undefined; now: Entry | undefined }[] = [];
  for (const [p, now] of next) {
    const before = snapshot.get(p);
    if (!sameEntry(before, now)) differing.push({ path: p, before, now });
  }
  if (differing.length === 0) return;

  state.seq = ++lastSeq;
  for (const { path: p, before, now } of differing) {
    if (now === undefined) snapshot.delete(p);
    else snapshot.set(p, now);
    state.log.push({ seq: state.seq, path: p, before });
  }
  // Whole looks are dropped, oldest first, so that no cursor sees a half of one.
  while (state.log.length > MAX_KEPT_CHANGES) {
    const oldest = state.log[0]!.seq;
    state.log = state.log.filter((entry) => entry.seq !== oldest);
    state.floor = oldest;
  }
}

async function fullLook(state: VaultState, root: string, env: Required<CheckEnvironment>): Promise<void> {
  const started = env.now();
  state.touched = new Set();
  try {
    const { found, moved } = await walkVault(root, state.snapshot ?? new Map(), env.isMoving);
    const finished = env.now();
    // A move started during the look: the tree seen may be half old, half new.
    if (moved) return;

    const touched = state.touched;
    if (state.snapshot === null) {
      state.snapshot = found;
      // A cursor made before this first look cannot be answered.
      state.seq = state.floor = ++lastSeq;
    } else {
      const next = new Map<string, Entry | undefined>(found);
      for (const known of state.snapshot.keys()) if (!found.has(known)) next.set(known, undefined);
      for (const p of touched) next.delete(p);
      commit(state, next);
    }
    state.lastLookEnd = finished;
    // Not again before 5 s and not before ten times as long as this look took.
    state.minGap = Math.min(MAX_LOOK_GAP_MS, Math.max(MIN_LOOK_GAP_MS, 10 * (finished - started)));
  } finally {
    state.touched = undefined;
  }
}

/** Looks at the whole vault if it is due; calls that arrive during a look share it. */
async function lookIfDue(state: VaultState, root: string, env: Required<CheckEnvironment>): Promise<void> {
  if (state.inflight) return state.inflight;
  if (env.isMoving()) return;
  if (state.snapshot !== null && env.now() - state.lastLookEnd < state.minGap) return;
  const look = fullLook(state, root, env).finally(() => {
    state.inflight = undefined;
  });
  state.inflight = look;
  return look;
}

/** The vault as the last whole look found it, after another one if that is due: shares the looks of the page. Null before the first. */
export async function recentEntries(root: string): Promise<ReadonlyMap<string, Entry> | null> {
  const state = stateFor(vaultIdentity(root));
  await lookIfDue(state, root, { now: () => performance.now(), isMoving: isStructureChanging });
  return state.snapshot && new Map(state.snapshot);
}

/**
 * The notes the GM has open are `stat`ed on every call, so that their changes show at once. Only
 * those the last full look listed: on a Windows drive the old spelling of a renamed note still
 * answers `stat`, and would come back as a second note.
 */
async function lookAtOpen(
  state: VaultState,
  root: string,
  open: readonly unknown[],
  isMoving: () => boolean,
): Promise<void> {
  const known = state.snapshot!;
  const paths = [...new Set(open.slice(0, MAX_OPEN_NOTES))].filter(
    (p): p is string => typeof p === "string" && validateNotePath(p) === null && known.has(p),
  );
  const limit = limiter(STAT_AT_ONCE);
  const look = (rel: string) => limit(async () => {
    const abs = path.join(root, ...rel.split("/"));
    try {
      return await statFile(root, abs, (await fs.lstat(abs)).isSymbolicLink());
    } catch (err) {
      return GONE.has(errorCode(err) ?? "") ? ("gone" as const) : ("unreadable" as const);
    }
  });
  const results = new Map(await Promise.all(paths.map(async (rel) => [rel, await look(rel)] as const)));
  const gone = paths.filter((rel) => results.get(rel) === "gone");
  if (gone.length > 0) {
    await delay(GONE_AGAIN_MS);
    await Promise.all(gone.map(async (rel) => results.set(rel, await look(rel))));
    await assertListable(root);
  }
  // Files being moved now may be missing only for this moment.
  if (isMoving()) return;
  const next = new Map<string, Entry | undefined>();
  for (const [rel, entry] of results) {
    if (entry === "unreadable") continue;
    next.set(rel, entry === "gone" ? undefined : entry);
    state.touched?.add(rel);
  }
  commit(state, next);
}

/** What changed after `cursor`, by what is true now. */
function changesSince(state: VaultState, cursor: number) {
  const before = new Map<string, Entry | undefined>();
  for (const entry of state.log) {
    if (entry.seq > cursor && !before.has(entry.path)) before.set(entry.path, entry.before);
  }
  const lists = { changed: [] as string[], added: [] as string[], removed: [] as string[] };
  for (const [p, was] of before) {
    const now = state.snapshot!.get(p);
    if (was === undefined && now === undefined) continue; // made and removed since
    if (was === undefined || (now !== undefined && was.kind !== now.kind)) lists.added.push(p);
    else if (now === undefined) lists.removed.push(p);
    else if (now.kind === "file" && !sameEntry(was, now)) lists.changed.push(p);
  }
  for (const list of Object.values(lists)) list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return lists;
}

/**
 * What changed in the vault since `cursor`. A missing, malformed, foreign or too old cursor gets
 * `rescan: true` and a fresh cursor. 503 when the vault cannot be listed; nothing is forgotten then.
 */
export async function checkVault(
  request: CheckRequest,
  environment: CheckEnvironment = {},
): Promise<NoteChangesDTO> {
  const env = { now: environment.now ?? (() => performance.now()), isMoving: environment.isMoving ?? isStructureChanging };
  const root = await vaultRoot();
  const vaultId = vaultIdentity(root);
  const state = stateFor(vaultId);

  await lookIfDue(state, root, env);
  if (state.snapshot !== null && !env.isMoving()) await lookAtOpen(state, root, request.open ?? [], env.isMoving);

  const empty = { changed: [], added: [], removed: [] };
  const cursor = parseCursor(request.cursor, vaultId);
  // Without a first look nothing can be answered; its cursor is refused later.
  if (state.snapshot === null) return { vaultId, cursor: makeCursor(state), ...empty, rescan: true };
  if (cursor === null || cursor < state.floor || cursor > state.seq) {
    return { vaultId, cursor: makeCursor(state), ...empty, rescan: true };
  }
  return { vaultId, cursor: makeCursor(state), ...changesSince(state, cursor), rescan: false };
}
