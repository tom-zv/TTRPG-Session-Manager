import { useCallback, useEffect, useRef, useState } from "react";
import type { ScoreStatus } from "./ScoreInput.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { expandedOrder, slotEntered, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { moveInTie, placeByDexterity, resetTie } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";

export interface UnsavedField { label: string; status: ScoreStatus }
export type EntryFailure = "refused" | "unanswered";
type Facts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "dexterity" | "role">>;

interface Options {
  encounter: DnD5eEncounter;
  actions: DnD5eEncounterActions;
  facts: Facts | undefined;
  /** Whether the last request got no answer, which a refusal does not mean. */
  unanswered?: () => boolean;
}

const SETTLE_MS = 4000;

/**
 * Score entry for the opening turns. Every request goes out one at a time against the version the
 * board had when it was sent. After a total is accepted, the turn takes its place in its tie by
 * full Dexterity, and a deliberate order of the other turns is left alone.
 */
export function useInitiativeEntry({ encounter, actions, facts, unanswered }: Options) {
  const latest = useRef(encounter);
  const waiting = useRef<{ version: number; done: () => void }[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [pending, setPending] = useState(0);
  const [failure, setFailure] = useState<EntryFailure>();
  // Fields whose typed text is not what the board holds, by the turn's own ID. Labels may repeat.
  const [fields, setFields] = useState<ReadonlyMap<string, UnsavedField>>(new Map());
  const report = useCallback((fieldId: string, label: string, status: ScoreStatus | undefined) => setFields(current => {
    const held = current.get(fieldId);
    if (held?.status === status && held?.label === label) return current;
    const next = new Map(current);
    if (status) next.set(fieldId, { label, status });
    else next.delete(fieldId);
    return next;
  }), []);
  useEffect(() => {
    latest.current = encounter;
    waiting.current = waiting.current.filter(entry => {
      if (encounter.version <= entry.version) return true;
      entry.done();
      return false;
    });
  }, [encounter]);

  const settled = (version: number) => latest.current.version > version ? Promise.resolve() : new Promise<void>(resolve => {
    const entry = { version, done: resolve };
    waiting.current.push(entry);
    setTimeout(resolve, SETTLE_MS);
  });
  const board = () => rosterState({ ...latest.current, entityStates: latest.current.entities });

  /** The caller sees whether the change was accepted. A refusal or silence never retries on its own. */
  const run = useCallback((work: () => Promise<boolean>, quiet = false): Promise<boolean> => {
    setPending(count => count + 1);
    setFailure(undefined);
    const next = queue.current.then(async () => {
      let accepted = false;
      try {
        accepted = await work();
      } finally {
        setPending(count => count - 1);
      }
      if (!accepted && !quiet) setFailure(unanswered?.() ? "unanswered" : "refused");
      return accepted;
    });
    queue.current = next.catch(() => false);
    return next;
  }, [unanswered]);

  const placeAll = async (slotIds: readonly string[], sent: number) => {
    await settled(sent);
    let current = board();
    let accepted = true;
    for (const id of slotIds) {
      const order = placeByDexterity(current, id as never, facts ?? new Map());
      const stored = expandedOrder(turnSlots(current));
      if (order.some((member, index) => member !== stored[index])) {
        accepted = await actions.roster.apply(current.version, { type: "order", initiativeOrder: order });
        if (!accepted) break;
        await settled(current.version);
        current = board();
      }
    }
    return accepted;
  };

  // A score that arrives by another route, such as the builder, a Library receipt or another GM, takes
  // its place in its tie the same way. Scores already on the board when it opened were arranged by someone.
  const seen = useRef<Map<number, number>>(undefined);
  useEffect(() => {
    const state = rosterState({ ...encounter, entityStates: encounter.entities });
    const now = new Map(state.entityStates.filter(member => member.initiativeEntered && !member.inGrave)
      .map(member => [member.instanceId, member.initiative]));
    const before = seen.current;
    if (before && !facts) return;
    seen.current = now;
    if (!before) return;
    const fresh = turnSlots(state).filter(slot => slotEntered(state, slot) &&
      slot.memberIds.some(id => now.has(id) && before.get(id) !== now.get(id))).map(slot => slot.id);
    if (fresh.length) void run(() => placeAll(fresh, 0), true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- placeAll and run read the latest board through refs
  }, [encounter, facts]);

  const slotOf = (instanceId: number) => {
    const state = board();
    return turnSlots(state).find(slot => slot.memberIds.includes(instanceId))?.id;
  };

  /** A total, or null to leave the turn blank. */
  const save = (instanceId: number, initiative: number | null) => run(async () => {
    const sent = board().version;
    if (!await actions.roster.apply(sent, { type: "initiative", instanceId, initiative })) return false;
    const slot = initiative === null ? undefined : slotOf(instanceId);
    return slot ? placeAll([slot], sent) : true;
  });

  const rollMissing = () => run(async () => {
    const before = board();
    const blanks = new Set(turnSlots(before).filter(slot => slot.memberIds.every(id =>
      !before.entityStates.find(member => member.instanceId === id)?.initiativeEntered)).map(slot => slot.id));
    if (!await actions.prep.rollMissing(before)) return false;
    await settled(before.version);
    const after = board();
    const filled = turnSlots(after).filter(slot => blanks.has(slot.id) && slot.memberIds.some(id =>
      after.entityStates.find(member => member.instanceId === id)?.initiativeEntered)).map(slot => slot.id);
    return placeAll(filled, before.version);
  });

  const reroll = (instanceId: number) => run(async () => {
    const sent = board().version;
    if (!await actions.prep.reroll(sent, instanceId)) return false;
    const slot = slotOf(instanceId);
    return slot ? placeAll([slot], sent) : true;
  });

  const reorder = (build: (state: ReturnType<typeof board>) => number[] | null) => run(async () => {
    const state = board();
    const order = build(state);
    return !order || actions.roster.apply(state.version, { type: "order", initiativeOrder: order });
  });
  const move = (slotId: string, delta: number) => reorder(state => moveInTie(state, slotId as never, delta));
  const useDexterity = (slotId: string) => reorder(state => resetTie(state, slotId as never, facts ?? new Map()));

  return {
    busy: pending > 0, failure, clearFailure: () => setFailure(undefined), save, rollMissing, reroll, move, useDexterity,
    /** The turns whose typed score the board does not hold yet, by field ID, and why. */
    unsaved: fields, report,
  };
}
