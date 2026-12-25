/**
 * The history of the vault's notes, as the notes service uses it: what a save replaces is kept, and a
 * renamed note takes its versions along. A history that fails never fails the save.
 *
 * Moves are taken from the records of the changes to the vault (`../operations/journal.ts`), so that one
 * whose line could not be written is made up for later. `openHistory` and `readHistory` belong in the
 * vault's queue, where no move is half done.
 */
import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteSaveReason, NoteVersionTextDTO, NoteVersionsDTO } from "shared/DTO/notes/types.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { isOperationId, readJournal, type MoveJournal } from "../operations/journal.js";
import { resolveBackupContext, type BackupContext } from "../vaultBackup/location.js";
import { errorCode, hashContent } from "../vaultStore.js";
import { DAY_MS, RETENTION_DAYS, parseLogDayEndMs, utcDayOf } from "./format.js";
import {
  cleanUp,
  keepVersion,
  listVersions,
  readVersion,
  recordMoves,
  recordedOperations,
  versionPlaceFromContext,
  type MoveRecord,
  type PathMove,
  type VersionPlace,
} from "./versionStore.js";

const FINAL_STATES: readonly string[] = ["verified", "failed", "restored", "accepted"];

/** Changes to the vault that need no further look, by store. Their state is final and their moves are recorded. */
const done = new Map<string, Set<string>>();

/** What the app wrote to a path last. It counts only while the vault's structure is as it was then. */
interface Written {
  hash: string;
  isAutosave: boolean;
  structure: string;
}
const written = new Map<string, Written>();
const keyOf = (vaultId: string, notePath: string) => `${vaultId}/${notePath}`;

interface Moves {
  /** Finished moves whose lines could not be written, oldest first. */
  unrecorded: MoveRecord[];
  /** Another value once a change to the vault's structure started or ended. */
  structure: string;
}

/** Whether the vault has a file under exactly this name, also on a drive that ignores case. */
async function hasExactly(root: string, rel: string): Promise<boolean> {
  let folder = root;
  for (const segment of rel.split("/")) {
    try {
      if (!(await fs.readdir(folder)).includes(segment)) return false;
    } catch (err) {
      if (["ENOENT", "ENOTDIR"].includes(errorCode(err) ?? "")) return false;
      throw err;
    }
    folder = path.join(folder, segment);
  }
  return true;
}

/** The notes a finished change moved. After **Keep as it is** the disk says which of them went. */
async function notesMovedBy({ state, moves }: MoveJournal, root: string): Promise<PathMove[]> {
  const moved: PathMove[] = [];
  for (const { from, to } of moves) {
    if (validateNotePath(from) !== null || validateNotePath(to) !== null) continue;
    if (state === "accepted" && (!(await hasExactly(root, to)) || await hasExactly(root, from))) continue;
    moved.push({ from, to });
  }
  return moved;
}

async function operationIds(store: string): Promise<string[]> {
  try {
    return (await fs.readdir(path.join(store, "operations")))
      .filter(name => name.endsWith(".json")).map(name => name.slice(0, -".json".length)).filter(isOperationId).sort();
  } catch (err) {
    if (errorCode(err) === "ENOENT") return [];
    throw err;
  }
}

/** Null when the record is damaged: that change is left out, and the others still count. */
async function readable(store: string, vaultId: string, id: string) {
  try {
    return await readJournal(store, vaultId, id);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    console.error("Notes: a change to the vault is missing from the notes' history.", err);
    return null;
  }
}

/**
 * Writes the lines of the finished moves that have none yet. The clean-up removes a line with its whole
 * day, so a move from such a day is not recorded again: at that place in the log it would be wrong.
 */
async function bringMovesUpToDate({ store, vaultId, root }: BackupContext, place: VersionPlace): Promise<Moves> {
  if (store === null || vaultId === null || root === null) return { unrecorded: [], structure: "" };
  const known = done.get(store) ?? new Set<string>();
  done.set(store, known);
  const ids = await operationIds(store);
  const unrecorded: MoveRecord[] = [];
  let recorded: ReadonlySet<string> | null = null;
  let isLogReadable = true;
  let lastState = "done";
  for (const id of ids) {
    if (known.has(id)) continue;
    const journal = await readable(store, vaultId, id);
    if (journal !== null && !FINAL_STATES.includes(journal.state)) {
      if (id === ids.at(-1)) lastState = journal.state;
      continue;
    }
    if (journal?.kind === "move" && (journal.state === "verified" || journal.state === "accepted")) {
      // Without the log every move counts as not recorded: naming one twice does no harm, leaving one out hides versions.
      recorded ??= await recordedOperations(place).catch((err: unknown) => {
        console.error("Notes: the moves recorded so far could not be read.", err);
        isLogReadable = false;
        return new Set<string>();
      });
      const now = new Date();
      const finished = utcDayOf(new Date(journal.finishedAt ?? journal.startedAt));
      const isExpired = parseLogDayEndMs(`${finished}.jsonl`)! <= now.getTime() - RETENTION_DAYS * DAY_MS;
      if (!isExpired && !recorded.has(id)) {
        const moves = await notesMovedBy(journal, root);
        try {
          // One that cannot be written holds back those after it, because their order counts.
          if (!isLogReadable) throw new Error("It is not known which moves are recorded");
          if (unrecorded.length > 0) throw new Error("An earlier move could not be recorded");
          const result = await recordMoves(place, moves, now, id);
          if (result.status === "unavailable") throw new Error(result.reason);
        } catch (err) {
          console.error("Notes: a move could not be recorded in the notes' history yet.", err);
          unrecorded.push({ at: now.toISOString(), moves, operationId: id });
          continue;
        }
      }
    }
    known.add(id);
  }
  return { unrecorded, structure: `${ids.at(-1) ?? ""}:${lastState}` };
}

/** The error as the GM reads it: no server path in it. */
function plainProblem(err: unknown): string {
  console.error("Notes: the replaced text could not be kept.", err);
  return ["ENOSPC", "EDQUOT"].includes(errorCode(err) ?? "")
    ? "The replaced text was not kept in the history. The backup disk is full"
    : "The replaced text was not kept in the history. The server log has the details";
}

export interface OpenHistory {
  /** Keeps what a save is about to replace. Says why when it could not. Never throws. */
  keep: (notePath: string, replaced: Buffer, reason: NoteSaveReason) => Promise<string | null>;
  /** Call after the app wrote `notePath`: null when its new text is not known. */
  wrote: (notePath: string, hash: string | null, reason?: NoteSaveReason) => void;
}

/** Brings the moves up to date and makes ready for a write. Never throws. */
export async function openHistory(): Promise<OpenHistory> {
  let context: BackupContext;
  try {
    context = await resolveBackupContext();
  } catch (err) {
    return { keep: () => Promise.resolve(plainProblem(err)), wrote: () => {} };
  }
  const place = versionPlaceFromContext(context);
  const moves = await bringMovesUpToDate(context, place).catch((err: unknown) => {
    console.error("Notes: the moves could not be read for the notes' history.", err);
    return null;
  });
  const { vaultId } = context;

  return {
    keep: async (notePath, replaced, reason) => {
      const last = vaultId === null ? undefined : written.get(keyOf(vaultId, notePath));
      const known = last && moves && last.structure === moves.structure ? last : null;
      const isOurs = known?.hash === hashContent(replaced);
      try {
        const kept = await keepVersion(place, {
          path: notePath,
          bytes: replaced,
          reason,
          replacedAppText: isOurs && known!.isAutosave,
          outside: known !== null && !isOurs,
          unrecorded: moves?.unrecorded,
        });
        return kept.status === "unavailable" ? `The replaced text was not kept in the history. ${kept.reason}` : null;
      } catch (err) {
        return plainProblem(err);
      }
    },
    wrote: (notePath, hash, reason) => {
      if (vaultId === null) return;
      if (hash === null || moves === null) written.delete(keyOf(vaultId, notePath));
      else written.set(keyOf(vaultId, notePath), { hash, isAutosave: reason === "autosave", structure: moves.structure });
    },
  };
}

function assertNotePath(notePath: string): void {
  const problem = validateNotePath(notePath);
  if (problem !== null) throw new ValidationError(problem);
}

async function openForReading(): Promise<{ place: VersionPlace; unrecorded: MoveRecord[] }> {
  const context = await resolveBackupContext();
  const place = versionPlaceFromContext(context);
  return { place, unrecorded: (await bringMovesUpToDate(context, place)).unrecorded };
}

export async function readHistory(notePath: string): Promise<NoteVersionsDTO> {
  assertNotePath(notePath);
  const { place, unrecorded } = await openForReading();
  const result = await listVersions(place, notePath, unrecorded);
  if (result.status === "unavailable") return { versions: [], problem: result.reason };
  return {
    versions: result.versions.map(({ id, at, reason, size, outside }) => ({ id, at, reason, size, outside: outside === true })),
    problem: null,
  };
}

export async function readVersionText(notePath: string, id: string): Promise<NoteVersionTextDTO> {
  assertNotePath(notePath);
  const { place, unrecorded } = await openForReading();
  const result = await readVersion(place, notePath, id, unrecorded);
  switch (result.status) {
    case "unavailable": throw new HttpError(503, result.reason);
    case "invalid-id":
    case "not-found": throw new NotFoundError("This note has no such version");
    case "missing":
    case "damaged": throw new HttpError(422, "The stored text of this version is damaged or missing");
    case "ok":
      if (!isUtf8(result.bytes)) throw new HttpError(422, "This version is not saved as UTF-8, so it cannot be shown here");
      return { id, content: result.bytes.toString("utf8") };
  }
}

let cleanedOn: string | null = null;

/** Called after the app wrote to the vault. Once a day it removes old versions, and nobody waits for it. */
export function startHistoryCleanUp(): void {
  const today = utcDayOf(new Date());
  if (cleanedOn === today) return;
  cleanedOn = today;
  resolveBackupContext()
    .then(context => cleanUp(versionPlaceFromContext(context)))
    .catch((err: unknown) => console.error("Notes: old versions could not be cleaned up.", err));
}
