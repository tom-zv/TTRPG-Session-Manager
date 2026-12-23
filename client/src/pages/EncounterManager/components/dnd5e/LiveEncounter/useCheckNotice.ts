import { useState } from "react";
import type { SaveRow } from "./Console/saveRows.js";

interface Seen { scope: string; runId?: string | null; ids: ReadonlySet<number> }
const join = (seen: ReadonlySet<number>, ids: number[]) => ids.every(id => seen.has(id)) ? seen : new Set([...seen, ...ids]);

/** The stored checks that came up and that the GM has not been shown. Each is told once: not again after it was closed,
 * listed or put off. What waited when the board was opened is no news. */
export function useCheckNotice({ scope, runId, phase, ready, shown, rows }: {
  scope: string; runId?: string | null; phase?: string;
  /** The checks are known. Until then nothing is told and nothing forgotten. */
  ready: boolean;
  /** A list with every due check is on screen. */
  shown: boolean;
  rows: SaveRow[];
}) {
  const [stored, setSeen] = useState<Seen>();
  const due = rows.flatMap(({ prompt }) => prompt.status === "due" ? prompt.id : []);
  let seen = stored;
  // Another fight tells its checks anew.
  if (phase === "setup" && (seen?.scope !== scope || seen.ids.size)) seen = { scope, ids: new Set() };
  if (ready) {
    if (seen?.scope !== scope) seen = { scope, runId, ids: new Set(due) };
    if (runId != null && runId !== seen.runId) seen = { scope, runId, ids: seen.runId == null ? seen.ids : new Set() };
    const ids = join(seen.ids, [...rows.flatMap(({ prompt }) => prompt.status === "deferred" ? prompt.id : []), ...(shown ? due : [])]);
    if (ids !== seen.ids) seen = { ...seen, ids };
  }
  if (seen !== stored) setSeen(seen);
  return {
    checks: ready && seen ? rows.filter(({ prompt }) => prompt.status === "due" && !seen.ids.has(prompt.id)) : [],
    dismiss: () => setSeen(latest => {
      const ids = latest && join(latest.ids, due);
      return latest && ids !== latest.ids ? { ...latest, ids: ids! } : latest;
    }),
  };
}
