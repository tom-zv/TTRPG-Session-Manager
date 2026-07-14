import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { DnD5eCombatCondition, DnD5eEntityState } from "../entity.js";
import { DnD5eEncounterState } from "../encounter.js";
import type { EncounterSettingsPatch } from "../settings.js";

type GlobalEventBase<T extends string, V extends object> = { type: T; values: V };
type TargetedEventBase<T extends string, V extends object = object> = { 
  type: T; 
  values: V & { targetId: number } 
};

export type DnD5eEncounterEvent = 
  | TargetedEventBase<'moveToGrave'>
  | TargetedEventBase<'restoreFromGrave', { hp: number }>
  | GlobalEventBase<'updateEncounterSettings', { patch: EncounterSettingsPatch }>
  | TargetedEventBase<'setDeathSaves', { successes: number; failures: number }>
  | GlobalEventBase<'addEntity', { templateId: number, name: string, hp: number, currentHp?: number, hidden?: boolean }>
  // Request only. The server expands it into ordinary addEntity events for replay.
  | GlobalEventBase<'markSecondaryPc', { templateId: number }>
  | GlobalEventBase<'addParty', Record<string, never>>
  | TargetedEventBase<'setConditions', { conditions: DnD5eCombatCondition[]; exhaustion?: number }>
  // Replay only. The server derives this from locked carry.
  | TargetedEventBase<'seedPcVitals', {
      carryRevision: number;
      vitals?: Pick<DnD5eEntityState, "maxHp" | "currentHp" | "tempHp" | "conditions" | "exhaustion">;
    }>
  | TargetedEventBase<'setHidden', { hidden: boolean }>
  | GlobalEventBase<'removeEntity', { instanceId: number }>
  | GlobalEventBase<'startCombat', Record<string, never>>
  | GlobalEventBase<'endCombat', Record<string, never>>
  | GlobalEventBase<'nextTurn', Record<string, never>>
  | GlobalEventBase<'resetEncounter', Record<string, never>>
  | TargetedEventBase<'damage', { source?: CombatEventSource; amount: number }>
  | TargetedEventBase<'heal', { source?: CombatEventSource; amount: number }>
  | TargetedEventBase<'setHp', { hp: number }>
  | TargetedEventBase<'setCurrentHp', { hp: number }>
  | TargetedEventBase<'setTempHp', { source?: CombatEventSource; tempHp: number }>
  | TargetedEventBase<'setInitiative', { initiative: number }>;

export type EntityEvent = Extract<DnD5eEncounterEvent, { values: { targetId: number } }>;
export type GlobalEvent = Exclude<DnD5eEncounterEvent, EntityEvent | { type: 'addParty' }>;

export function isEntityEvent(e: DnD5eEncounterEvent): e is EntityEvent {
  return 'targetId' in e.values;
}

export type GlobalHandlerMap = {
  [K in GlobalEvent['type']]: (
    state: DnD5eEncounterState, 
    e: Extract<GlobalEvent, { type: K }>
  ) => void;
}

export type PartialGlobalHandlerMap = Partial<GlobalHandlerMap>;

export type EntityHandlerMap = {
  [K in EntityEvent['type']]: (
    state: DnD5eEncounterState, 
    entity: DnD5eEntityState, 
    e: Extract<EntityEvent, { type: K }>
  ) => void;
}

export type PartialEntityHandlerMap = Partial<EntityHandlerMap>;
