/**
 * The saves of a note's text, one after another per note, whoever sends them: the editor, autosave, a
 * cue or a restored version. While one is under way nothing read of that note decides anything.
 */
import type { QueryClient } from "@tanstack/react-query";

interface Turns {
  last: Map<string, Promise<void>>;
  /** How many writes of a note have started, to tell whether one came between. */
  started: Map<string, number>;
}
const turnsOf = new WeakMap<QueryClient, Turns>();

function turns(queryClient: QueryClient): Turns {
  let found = turnsOf.get(queryClient);
  if (!found) turnsOf.set(queryClient, found = { last: new Map(), started: new Map() });
  return found;
}

/** Runs `write` once the writes of this note asked for before it are over. */
export function writeInTurn<T>(queryClient: QueryClient, path: string, write: () => Promise<T>): Promise<T> {
  const { last, started } = turns(queryClient);
  const run = () => {
    started.set(path, (started.get(path) ?? 0) + 1);
    return write();
  };
  const before = last.get(path);
  const turn = before ? before.then(run) : run();
  const over = turn.then(() => {}, () => {});
  last.set(path, over);
  void over.then(() => { if (last.get(path) === over) last.delete(path); });
  return turn;
}

export const isWriting = (queryClient: QueryClient, path: string): boolean => turns(queryClient).last.has(path);

export const writesStarted = (queryClient: QueryClient, path: string): number => turns(queryClient).started.get(path) ?? 0;

/** Resolves when no write of this note is under way, whether they worked or not. */
export async function writesSettled(queryClient: QueryClient, path: string): Promise<void> {
  const { last } = turns(queryClient);
  for (let turn = last.get(path); turn; turn = last.get(path)) await turn;
}
