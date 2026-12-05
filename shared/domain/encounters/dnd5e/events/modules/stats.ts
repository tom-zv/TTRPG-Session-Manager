import { PartialEntityHandlerMap } from "../types.js";
import { DnD5eEncounterState } from "../../encounter.js";
import { rebuildInitiativeOrder } from "../../initiative.js";

/**
 * Recalculate the initiative order based on current entity initiatives
 */
function updateInitiativeOrder(state: DnD5eEncounterState): void {
  rebuildInitiativeOrder(state);
}

export const statHandlers = {
  setConditions(state, entity, event): void {
    entity.conditions = event.values.conditions.map(({ name, duration, carry }) => ({
      name, duration, startedOnRound: duration === null ? null : state.currentRound,
      ...(carry ? { carry } : {}),
    }));
    if (event.values.exhaustion !== undefined) entity.exhaustion = event.values.exhaustion;
  },
  seedPcVitals(_state, entity, event): void {
    const { carryRevision, vitals } = event.values;
    entity.pcCarryRevision = carryRevision;
    entity.deathSaveSuccesses = 0;
    entity.deathSaveFailures = 0;
    if (vitals) Object.assign(entity, vitals);
  },
  setHidden(_state, entity, event): void {
    entity.hidden = event.values.hidden;
  },
  setInitiative(state, entity, event): void {
    entity.initiative = event.values.initiative;
    updateInitiativeOrder(state);
  },
} satisfies PartialEntityHandlerMap;
