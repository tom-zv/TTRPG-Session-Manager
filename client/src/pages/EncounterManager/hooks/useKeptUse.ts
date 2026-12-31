import { useEffect, useRef } from "react";
import type { CombatTargets, KeptUse } from "./useCombatTargets.js";

type Drafts = Pick<CombatTargets, "draft" | "held">;

/** Both places for a draft, whole. One on its way when the page goes is one without an answer. */
function keep({ draft, held }: Drafts): KeptUse[] {
  return [draft, held].flatMap((value, place) => {
    if (!value?.use?.pick && !value?.use?.submitted) return [];
    const { use, ids, left, source, dirty, sentTo, pending } = value;
    const unconfirmed = value.unconfirmed || !!pending && !!use.submitted;
    return [{ use, ids, left, source, dirty, sentTo: sentTo ?? (unconfirmed ? ids : undefined), failed: value.failed || unconfirmed, unconfirmed, held: place === 1 }];
  });
}

/** Reads what this tab kept. Anything unreadable is nothing. */
function read(key: string): KeptUse[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept as KeptUse[] : [];
  } catch { return []; }
}

/**
 * Keeps uses through a reload of this tab, so that a roll is not typed twice and one already sent can be
 * checked. `key` names the viewer and the fight, and is absent while they are not known.
 */
export function useKeptUse(key: string | undefined, targets: CombatTargets | undefined) {
  const restored = useRef<string>(undefined);
  const work = targets ? keep(targets) : [];
  const kept = work.length ? JSON.stringify(work) : undefined;
  const { restoreUses, ready } = targets ?? {};
  useEffect(() => {
    if (!key || !restoreUses || !ready) return;
    if (restored.current !== key) {
      restored.current = key;
      const last = read(key);
      if (last.length) return restoreUses(last);
    }
    try {
      if (kept) sessionStorage.setItem(key, kept);
      else sessionStorage.removeItem(key);
    } catch { /* A full or blocked store only costs the draft. */ }
  }, [key, kept, restoreUses, ready]);
}
