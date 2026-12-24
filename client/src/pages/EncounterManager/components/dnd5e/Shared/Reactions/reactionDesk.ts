import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import type { ReactionLeft } from "src/pages/Compendium/components/pcSheet/play/reactionLeft.js";

/**
 * What the roster and the open reader tell each other about reactions. The reader says what is left while its
 * sheet is current, so a row never opens a sheet of its own. The roster asks the reader to show the reactions
 * of the combatant it opened.
 */
type Desk = {
  left?: { entityId: number; byKey: ReadonlyMap<string, ReactionLeft> };
  /** The instance whose reader must show its reactions once. */
  wanted?: number;
};

let desk: Desk = {};
const listeners = new Set<() => void>();
const update = (patch: Desk) => {
  desk = { ...desk, ...patch };
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** What is left of each reaction by Play key, only while this character's sheet is open and current. */
export const useReactionsLeft = (entityId: number) =>
  useSyncExternalStore(subscribe, () => desk.left?.entityId === entityId ? desk.left.byKey : undefined);

/** Publishes the open sheet's answer, and takes it back in the same paint it stops being current. */
export function usePublishReactionsLeft(entityId: number, byKey: ReadonlyMap<string, ReactionLeft> | undefined) {
  useLayoutEffect(() => {
    if (!byKey) return;
    const left = { entityId, byKey };
    update({ left });
    return () => { if (desk.left === left) update({ left: undefined }); };
  }, [entityId, byKey]);
}

const REQUEST_LASTS = 15_000;
let expiry: ReturnType<typeof setTimeout> | undefined;

/** Asks the reader of this combatant to show its reactions. One that never opens is not asked later. */
export function wantReactions(instanceId: number) {
  clearTimeout(expiry);
  expiry = setTimeout(reactionsShown, REQUEST_LASTS);
  update({ wanted: instanceId });
}

export function reactionsShown() {
  clearTimeout(expiry);
  update({ wanted: undefined });
}

const readers = new Set<{ instanceId: number }>();

/** Whether this reader was asked to show its reactions. The request ends with the reader. */
export function useWantedReactions(instanceId: number): boolean {
  const wanted = useSyncExternalStore(subscribe, () => desk.wanted);
  useEffect(() => {
    const reader = { instanceId };
    readers.add(reader);
    return () => {
      readers.delete(reader);
      // A reader that mounts again at once, as in React's strict mode, is still the one that was asked.
      queueMicrotask(() => {
        if (desk.wanted === instanceId && ![...readers].some(other => other.instanceId === instanceId)) reactionsShown();
      });
    };
  }, [instanceId]);
  return wanted === instanceId;
}
