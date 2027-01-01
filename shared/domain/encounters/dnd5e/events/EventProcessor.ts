import { projectBoard, replaceEffects } from "../combat/applicationEvents.js";
import { normalizeEffects } from "../combat/legacyConditions.js";
import { DnD5eEncounterState } from "../encounter.js";
import { DnD5eEntityState } from "../entity.js";
import { DnD5eEncounterEvent, EntityEvent, isEntityEvent } from "./types.js";
import { replayRosterChange, rosterState } from "../combat/rosterReplay.js";
import { currentHpAfter } from "../combat/hitPointsNow.js";
import { assignCurrentHp } from "./modules/hp.js";
import { EntityHandlers, GlobalHandlers } from "./modules/index.js";

export class DnD5eEventProcessor {
  static applyEvent(encounter: DnD5eEncounterState, event: DnD5eEncounterEvent): void {
    if (event.type === "effect") throw new Error("Effect requests must be expanded by the server");
    if (event.type === "effectChange") {
      if (event.values.kind === "exhaustion") {
        DnD5eEventProcessor.findEntity(encounter, event.values.affectedIds[0]).exhaustion = event.values.level;
        return;
      }
      const { keys, resolved, nextId } = event.values;
      const current = encounter.effects ?? normalizeEffects(rosterState(encounter));
      const next = replaceEffects(current, keys, resolved, nextId);
      projectBoard(encounter, next);
      for (const member of encounter.entityStates) {
        const hp = currentHpAfter(member, current, next, encounter.phase === "running");
        if (hp !== member.currentHp) assignCurrentHp(member, hp);
      }
      return;
    }
    if (event.type === "useWizard") throw new Error("A Wizard action must be resolved by the server");
    if (event.type === "moveMark") throw new Error("Moving a mark must be resolved by the server");
    if (event.type === "useCast") throw new Error("A cast must be paid for by the server");
    if (event.type === "useTrade") throw new Error("A trade must be paid for by the server");
    if (event.type === "useReaction") throw new Error("A named reaction must be paid for by the server");
    if (event.type === "useArtificer") throw new Error("An Artificer action must be resolved by the server");
    if (event.type === "useDruid") throw new Error("A Druid action must be resolved by the server");
    if (event.type === "addParty") throw new Error("Add party must be expanded by the server");
    if (event.type === "history") throw new Error("History must be expanded by the server");
    if (event.type === "useAction") throw new Error("Action uses must be resolved by the server");
    if (event.type === "reviewDamage") throw new Error("Reviewed damage must be expanded by the server");
    if (event.type === "roster") throw new Error("Roster requests must be expanded by the server");
    if (event.type === "rosterChange") return replayRosterChange(encounter, event.values);
    if (isEntityEvent(event)) {
      const entity = DnD5eEventProcessor.findEntity(encounter, event.values.targetId);
      
      const handler = EntityHandlers[event.type] as (
        state: DnD5eEncounterState,
        entity: DnD5eEntityState,
        evnt: Extract<EntityEvent, { type: typeof event.type }>
      ) => void;

      handler(encounter, entity, event);
      return;
    } else {
      const handler = GlobalHandlers[event.type] as (
        state: DnD5eEncounterState,
        evnt: Extract<DnD5eEncounterEvent, { type: typeof event.type }>
      ) => void;

      handler(encounter, event as Extract<DnD5eEncounterEvent, { type: typeof event.type }>);
      if (event.type === "resetEncounter") {
        // A stale edit from the previous run must not identify a new application.
        const nextId = encounter.effects?.nextId ?? 1;
        delete encounter.effects;
        encounter.effects = { ...normalizeEffects(rosterState(encounter)), nextId };
      }
    }
  }

  private static findEntity(state: DnD5eEncounterState, instanceId: number): DnD5eEntityState {
    const entity = state.entityStates.find((e) => e.instanceId === instanceId);
    if (!entity) throw new Error(`Entity ${instanceId} not found`);
    return entity;
  }
}
