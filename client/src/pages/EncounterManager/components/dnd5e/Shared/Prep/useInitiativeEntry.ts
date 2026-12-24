import { useCallback, useEffect, useRef, useState } from "react";
import type { ScoreStatus } from "./ScoreInput.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { moveInTie, resetTie } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { secondTurnCommands } from "../Menus/sharedTurns.js";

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
 * board had when it was sent. The server saves a total together with its place in a tie.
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
  const run = useCallback((work: () => Promise<boolean>): Promise<boolean> => {
    setPending(count => count + 1);
    setFailure(undefined);
    const next = queue.current.then(async () => {
      let accepted = false;
      try {
        accepted = await work();
      } finally {
        setPending(count => count - 1);
      }
      if (!accepted) setFailure(unanswered?.() ? "unanswered" : "refused");
      return accepted;
    });
    queue.current = next.catch(() => false);
    return next;
  }, [unanswered]);

  /** Send against the board as it is now. An accepted change holds the queue until it arrives here. */
  const send = (request: (state: ReturnType<typeof board>) => Promise<boolean>) => async () => {
    const state = board();
    const accepted = await request(state);
    if (accepted) await settled(state.version);
    return accepted;
  };
  /** A total, or null to leave the turn blank. `extra` is the second turn of this combatant. */
  const save = (instanceId: number, initiative: number | null, extra?: true) => run(send(({ version }) =>
    actions.roster.apply(version, { type: "initiative", instanceId, initiative, ...(extra && { extra }) })))
    .then(accepted => accepted || (unanswered?.() ? "unanswered" as const : false));
  const rollMissing = () => run(send(state => actions.prep.rollMissing(state)));
  const reroll = (instanceId: number, extra?: true) => run(send(({ version }) => actions.prep.reroll(version, instanceId, extra)));

  const reorder = (build: (state: ReturnType<typeof board>) => SlotId[] | null) => run(async () => {
    const state = board();
    const positions = build(state);
    return !positions || actions.roster.apply(state.version, { type: "order", positions });
  });
  const move = (slotId: SlotId, delta: number) => reorder(state => moveInTie(state, slotId, delta));
  const useDexterity = (slotId: SlotId) => reorder(state => resetTie(state, slotId, facts ?? new Map()));
  /** Adds the second turn blank, or takes it away with its score. */
  const setSecondTurn = (instanceId: number, second: boolean) => run(send(async ({ version, roster }) => {
    if (!second) return actions.roster.apply(version, { type: "removeTurn", instanceId });
    const commands = secondTurnCommands(roster.groups, instanceId, null);
    return !!commands && actions.applyRosterBatch(version, commands);
  }));

  return {
    busy: pending > 0, failure, clearFailure: () => setFailure(undefined), save, rollMissing, reroll, move, useDexterity, setSecondTurn,
    /** The turns whose typed score the board does not hold yet, by field ID, and why. */
    unsaved: fields, report,
  };
}
