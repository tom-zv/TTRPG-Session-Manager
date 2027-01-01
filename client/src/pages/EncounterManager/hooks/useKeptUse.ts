import { useEffect, useRef } from "react";
import type { CombatTargets, KeptUse } from "./useCombatTargets.js";

type Drafts = Pick<CombatTargets, "draft" | "held">;

/** Both places for a draft, whole. One on its way when the page goes is one without an answer. */
function keep({ draft, held }: Drafts): KeptUse[] {
  return [draft, held].flatMap((value, place) => {
    if (!value?.use?.pick && !value?.use?.submitted) return [];
    const { use: { rows, ...use }, ids, left, source, dirty, sentTo, pending } = value;
    const unconfirmed = value.unconfirmed || !!pending && !!use.submitted;
    // A tick without an answer is no more than where somebody was in the open form.
    return [{ use: { ...use, rows: rows.map(({ ticked: _, ...row }) => row) }, ids, left, source, dirty, sentTo: sentTo ?? (unconfirmed ? ids : undefined), failed: value.failed || unconfirmed, unconfirmed, held: place === 1 }];
  });
}

/** Reads what this tab kept. Anything unreadable is nothing. */
function read(key: string): KeptUse[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept as KeptUse[] : [];
  } catch { return []; }
}

/** What was not sent, by whether it comes back: a use does, any other action does not. */
export function sortUnsent({ draft, held }: Drafts, connectionLost: boolean) {
  const unsent = [connectionLost && draft?.unsent ? undefined : draft, held].filter(value => value && !value.pending && !value.unconfirmed);
  return { returns: unsent.some(value => value?.use?.pick), drops: unsent.some(value => !value?.use?.pick) };
}

/**
 * Keeps uses through a reload of this tab and through a lost connection, so that a roll is not typed twice and one already
 * sent can be checked. `key` names the viewer and the fight, and is absent while they are not known.
 * `away`: the connection took the drafts from the board, and what was kept is put back once it is read again. `back` says whether there was any.
 */
export function useKeptUse(key: string | undefined, targets: CombatTargets | undefined, away: boolean, back: (found: boolean) => void) {
  const restored = useRef<string>(undefined);
  const work = targets ? keep(targets) : [];
  const kept = work.length ? JSON.stringify(work) : undefined;
  const { restoreUses, ready } = targets ?? {};
  // Asked on every render, since each answer makes the next one the same.
  useEffect(() => {
    if (!key || !restoreUses || !ready) return;
    if (restored.current !== key || away) {
      restored.current = key;
      // One without an answer never left the board.
      const here = new Set(work.map(({ use }) => use?.useId));
      const last = read(key).filter(({ use }) => !here.has(use?.useId));
      if (away) back(last.length > 0);
      if (last.length) return restoreUses(last);
    }
    try {
      if (kept) sessionStorage.setItem(key, kept);
      else sessionStorage.removeItem(key);
    } catch { /* A full or blocked store only costs the draft. */ }
  });
}
