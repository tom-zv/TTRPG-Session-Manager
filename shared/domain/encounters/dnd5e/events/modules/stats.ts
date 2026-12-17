import { PartialEntityHandlerMap } from "../types.js";
import { replayRosterChange } from "../../combat/rosterReplay.js";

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
  setHidden(state, entity, event): void {
    replayRosterChange(state, { type: "edit", instanceId: entity.instanceId, hidden: event.values.hidden });
  },
  setInitiative(state, entity, event): void {
    replayRosterChange(state, { type: "initiative", instanceId: entity.instanceId, initiative: event.values.initiative });
  },
} satisfies PartialEntityHandlerMap;
