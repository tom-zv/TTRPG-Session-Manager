import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { isCounter, spendParts } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

/** What a creature has used of its stat block is the GM's alone, so it never leaves the server for a player. */
const withoutCounters = <T extends object>(spends: T): T =>
  Object.fromEntries(Object.entries(spends).filter(([key]) => !isCounter(spendParts(key).kind))) as T;

export const playerState = (state: DnD5eEncounterState): DnD5eEncounterState =>
  state.spends ? { ...state, spends: withoutCounters(state.spends) } : state;

/** The same operation when it holds no counter, so that everybody gets one message. */
export function playerOperation(operation: EncounterOperation): EncounterOperation {
  let changed = false;
  const appliedEvents = (operation.appliedEvents as DnD5eEncounterEvent[]).flatMap((event): DnD5eEncounterEvent[] => {
    if (event.type === "setSpend" && isCounter(event.values.kind)) {
      changed = true;
      return [];
    }
    if (event.type !== "restoreCombat") return [event];
    const steps = event.values.steps.map(step => step.map(change => {
      if (change.scope !== "spends" || !Object.keys({ ...change.before, ...change.after }).some(key => isCounter(spendParts(key).kind))) return change;
      changed = true;
      return { ...change, before: withoutCounters(change.before), after: withoutCounters(change.after) };
    }));
    return [{ ...event, values: { ...event.values, steps } }];
  });
  return changed ? { ...operation, appliedEvents } : operation;
}
