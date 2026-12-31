import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { isCounter, spendParts } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { withoutCreatureUses } from "shared/domain/encounters/dnd5e/view.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

/** What a creature has used of its stat block is the GM's alone, so it never leaves the server for a player. */
const withoutCounters = <T extends object>(spends: T): T =>
  Object.fromEntries(Object.entries(spends).filter(([key]) => !isCounter(spendParts(key).kind))) as T;

/** A board has no empty list of notices, as in `replaceEffects`. */
function boardEffects(effects: EffectsState): EffectsState {
  const { followUps, ...rest } = withoutCreatureUses(effects);
  return { ...rest, ...(followUps?.length && { followUps }) };
}

/** The board without that, and without what a creature's use could still do to whoever is under its effect. */
export const playerState = ({ spends, effects, ...state }: DnD5eEncounterState): DnD5eEncounterState =>
  ({ ...state, ...(spends && { spends: withoutCounters(spends) }), ...(effects && { effects: boardEffects(effects) }) });

/** The same operation when it holds nothing of that, so that everybody gets one message. */
export function playerOperation(operation: EncounterOperation): EncounterOperation {
  let changed = false;
  const appliedEvents = (operation.appliedEvents as DnD5eEncounterEvent[]).flatMap((event): DnD5eEncounterEvent[] => {
    if (event.type === "setSpend" && isCounter(event.values.kind)) {
      changed = true;
      return [];
    }
    if (event.type === "effectChange" && "resolved" in event.values) {
      const resolved = withoutCreatureUses(event.values.resolved);
      if (resolved === event.values.resolved) return [event];
      changed = true;
      return [{ ...event, values: { ...event.values, resolved } }];
    }
    if (event.type !== "restoreCombat") return [event];
    const steps = event.values.steps.map(step => step.map(change => {
      if (change.scope === "effects") {
        const before = withoutCreatureUses(change.before), after = withoutCreatureUses(change.after);
        if (before === change.before && after === change.after) return change;
        changed = true;
        return { ...change, before, after };
      }
      if (change.scope !== "spends" || !Object.keys({ ...change.before, ...change.after }).some(key => isCounter(spendParts(key).kind))) return change;
      changed = true;
      return { ...change, before: withoutCounters(change.before), after: withoutCounters(change.after) };
    }));
    return [{ ...event, values: { ...event.values, steps } }];
  });
  return changed ? { ...operation, appliedEvents } : operation;
}
