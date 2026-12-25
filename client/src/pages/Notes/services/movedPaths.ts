import type { NoteOperationDTO } from "shared/DTO/notes/types.js";

/**
 * Where a note is now after `operation`, for a path from before or after it; null when nothing is
 * known to have another path. `existing` are the paths of the tree, which decide: a path that still
 * exists keeps its name, so a tree read before the move, or a half finished one, renames nothing wrongly.
 */
export function currentPathOf(
  { state, moves }: Pick<NoteOperationDTO, "state" | "moves">,
  existing: ReadonlySet<string>,
): ((path: string) => string) | null {
  if (state === "running" || state === "failed") return null;
  const renamed = new Map<string, string>();
  for (const { from, to } of moves) {
    if (existing.has(to) && !existing.has(from)) renamed.set(from, to);
    // After Put back. A kept or finished move does not go back by itself.
    if (state === "restored" && existing.has(from) && !existing.has(to)) renamed.set(to, from);
  }
  return renamed.size === 0 ? null : path => renamed.get(path) ?? path;
}
