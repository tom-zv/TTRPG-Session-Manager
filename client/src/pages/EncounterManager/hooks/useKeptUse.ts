import { useEffect, useRef } from "react";
import type { CombatTargets, UseOpening } from "./useCombatTargets.js";

/** Reads what this tab kept. Anything unreadable is nothing. */
function read(key: string): Pick<UseOpening, "ids"> & { use: NonNullable<UseOpening["use"]> } | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined;
  } catch { return undefined; }
}

/**
 * Keeps an open use through a reload of this tab, so that a roll is not typed twice and one already sent can be
 * checked. `key` names the viewer and the fight, and is absent while they are not known.
 */
export function useKeptUse(key: string | undefined, targets: CombatTargets | undefined) {
  const restored = useRef<string>(undefined);
  const work = [targets?.draft, targets?.held].find(draft => draft?.use?.pick);
  const kept = work && JSON.stringify({ use: work.use, ids: work.ids });
  const { beginUse, draft, ready } = targets ?? {};
  useEffect(() => {
    if (!key || !beginUse || !ready) return;
    if (restored.current !== key) {
      restored.current = key;
      const last = draft ? undefined : read(key);
      if (last && beginUse({ ...last, source: last.use.actor && { kind: "combatant", instanceId: last.use.actor.instanceId }, unconfirmed: !!last.use.submitted })) return;
    }
    try {
      if (kept) sessionStorage.setItem(key, kept);
      else sessionStorage.removeItem(key);
    } catch { /* A full or blocked store only costs the draft. */ }
  }, [key, kept, beginUse, draft, ready]);
}
