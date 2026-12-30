import type { PartialEntityHandlerMap } from "../types.js";
import { replayRosterChange } from "../../combat/rosterReplay.js";

export const graveHandlers = {
  moveToGrave(state, entity, event) {
    if (entity.inGrave || entity.inReserve) return;
    replayRosterChange(state, { type: "bury", instanceId: entity.instanceId, ...(event.values.shown && { shown: true }) });
    const buried = state.entityStates.find(member => member.instanceId === entity.instanceId)!;
    if (event.values.burial) buried.burial = { ...event.values.burial };
    else delete buried.burial;
  },
  restoreFromGrave(state, entity, event) {
    if (!entity.inGrave) return;
    replayRosterChange(state, { type: "restore", instanceId: entity.instanceId, positions: event.values.positions });
    const restored = state.entityStates.find(member => member.instanceId === entity.instanceId)!;
    delete restored.burial;
    restored.currentHp = event.values.hp;
    // The server refuses more than the maximum. Only older records still raise it here.
    restored.maxHp = Math.max(restored.maxHp, restored.currentHp);
    if (restored.currentHp > 0) {
      delete restored.stable;
      restored.deathSaveSuccesses = 0;
      restored.deathSaveFailures = 0;
    }
  },
  stabilize(_state, entity) {
    entity.stable = true;
    entity.deathSaveSuccesses = 0;
    entity.deathSaveFailures = 0;
  },
  setDeathSaves(_state, entity, event) {
    delete entity.stable;
    entity.deathSaveSuccesses = event.values.successes;
    entity.deathSaveFailures = event.values.failures;
  },
} satisfies PartialEntityHandlerMap;
