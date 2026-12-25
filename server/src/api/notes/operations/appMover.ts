/** Moves by the app itself: which program moves files, and the steps when it is this one. */
import type { NoteFileMoveDTO, NoteMover } from "shared/DTO/notes/types.js";
import type { MoveFailure } from "./obsidianBridge.js";
import { movedPaths, type MovePlan } from "./plan.js";
import { putBytes, renameWithoutReplacing } from "./putBack.js";
import { hashAt, inVault } from "./readVault.js";

/** Who moves files, by `NOTES_MOVE_WITH` in `server/.env`. */
export function chosenMover(): { mover: NoteMover } | { mover: null; problem: string } {
  const value = process.env.NOTES_MOVE_WITH?.trim() ?? "";
  if (value === "" || value === "obsidian") return { mover: "obsidian" };
  if (value === "app") return { mover: "app" };
  return { mover: null, problem: `NOTES_MOVE_WITH in server/.env is “${value}”. It can be “app” or “obsidian”, or stay empty. Change it, then restart the server` };
}

/** What carries out a move. */
export interface MoveSteps {
  /** Moves one file. Null when that is done. */
  move: (from: string, to: string) => Promise<MoveFailure | null>;
  /** Called once after the last file. Null when nothing is left to do. */
  finish: () => Promise<MoveFailure | null>;
}

interface AppMovePlan extends Pick<MovePlan, "after"> {
  moves: readonly NoteFileMoveDTO[];
  /** The hash each file has before it is touched. */
  before: readonly { path: string; sha256: string }[];
}

/**
 * The steps of the app. Every file gets its new name first, with whatever is in it, and only then the new
 * texts are written, each in one step and only over the bytes that are in the backup. So wherever it stops,
 * each file is whole at its old or its new place, with a text that the record knows or that somebody else wrote.
 */
export function appSteps(root: string, { moves, before, after }: AppMovePlan, contents: ReadonlyMap<string, Buffer>): MoveSteps {
  const known = new Map(before.map(({ path, sha256 }) => [path, sha256]));
  const moved = movedPaths(moves);
  const refuse = (message: string): MoveFailure => ({ message, refused: true });
  const attempt = async (path: string, what: string, step: () => Promise<MoveFailure | null>) => {
    try {
      return await step();
    } catch (err) {
      console.error(`Notes: a file could not be ${what}.`, err);
      return refuse(`${path} could not be ${what}`);
    }
  };
  /** Why the file at `place` is not the one that was backed up as `path`. */
  const look = async (path: string, place: string): Promise<MoveFailure | null> => {
    const hash = await hashAt(root, place);
    if (hash === known.get(path)) return null;
    return refuse(hash === null ? `${place} is not there any more` : `${place} was changed just now, so it was left alone`);
  };
  return {
    move: (from, to) => attempt(from, "moved", async () => {
      const failure = await look(from, from);
      if (failure) return failure;
      const result = await renameWithoutReplacing(inVault(root, from), inVault(root, to), known.get(from)!);
      if (result === "done") return null;
      return refuse(result === "taken" ? `There is something at ${to} now` : `${from} was changed just now, so it was left alone`);
    }),
    finish: async () => {
      for (const { path } of after) {
        const place = moved.get(path) ?? path;
        const failure = await attempt(place, "written", async () =>
          await look(path, place)
            ?? (await putBytes(inVault(root, place), contents.get(path)!, known.get(path)!, `${Date.now()}000000`)
              ? null : refuse(`${place} was changed just now, so it was left alone`)));
        if (failure) return failure;
      }
      return null;
    },
  };
}
