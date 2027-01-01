import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { RecordedIdentity } from "../publicIdentity.js";
import type { ApplicationIntent, ApplicationReplay, SaveResolution } from "../combat/applicationEvents.js";
import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import type { RosterRequest, ResolvedRosterChange } from "../combat/rosterRequest.js";
import type { ArrivalPlace, DeparturePlace, TurnToken } from "../combat/rosterTypes.js";
import type { ReminderAnswer, ReminderPlan, RemindersDue, ScheduleCommand } from "../combat/encounterSchedule.js";
import type { HeldConcentration } from "../combat/applications.js";
import type { DamageRequest } from "../combat/damageRequest.js";
import type { SpendChoice, SpendSeen } from "../combat/turnSpends.js";
import type { CombatRestore } from "../combat/restore.js";
import { BurialFacts, DnD5eCombatCondition, DnD5eEntityState } from "../entity.js";
import { DnD5eEncounterState } from "../encounter.js";
import type { EncounterSettingsPatch } from "../settings.js";
import type { OpeningVitals } from "../openingHp.js";
import type { ReactionRequest, ReactionUse } from "../../../../DTO/pcSheets/reactions.js";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcTradeCommand } from "../pcTrade.js";

export interface TurnAdvance {
  token: TurnToken;
  /** Sorted IDs and assignment revision per active member, in slot order. Never replayed. */
  controllers: EntityControllers[];
  pendingIds: string[];
  defer: boolean;
  resolutions?: SaveResolution[];
  /** GM only. One for every reminder the review showed, so one that changed since is reviewed again. */
  reminders?: ReminderAnswer[];
}

/** One PC's starting HP and the vitals the GM reviewed when choosing it. */
export interface OpeningHpChoice {
  instanceId: number;
  /** `full` is the maximum resolved at Start. An exact amount stays within the reviewed maximum.
   * `keep` starts as reviewed, for a PC taken back out of a whole-party change. */
  hp: number | "full" | "keep";
  reviewed: OpeningVitals;
}

/** Request only. The server records the resolved amounts in `seedPcVitals`. */
export interface OpeningHp {
  /** Board version the choices were reviewed on, so a changed roster needs another look. */
  expectedVersion: number;
  /** Set all to full. `choices` then lists every party PC that Start would claim, including the
   * ones already full or changed since, so a PC joining or leaving that set needs another look. */
  wholeParty?: true;
  choices: OpeningHpChoice[];
}

type GlobalEventBase<T extends string, V extends object> = { type: T; values: V };
type TargetedEventBase<T extends string, V extends object = object> = { 
  type: T; 
  values: V & { targetId: number } 
};

export type DnD5eEncounterEvent = 
  | TargetedEventBase<'moveToGrave', DeparturePlace & {
      /** Resolved by the server. Older records have none. */
      burial?: BurialFacts }>
  | TargetedEventBase<'restoreFromGrave', { hp: number;
      /** Request only. The board the GM reviewed, when the choice depended on whose turn it was. */
      expectedVersion?: number } & ArrivalPlace>
  | GlobalEventBase<'updateEncounterSettings', { patch: EncounterSettingsPatch }>
  /** Replay only. A resolved cast or the third actual success stops further saves. */
  | TargetedEventBase<'stabilize'>
  | TargetedEventBase<'setDeathSaves', { successes: number; failures: number }>
  /** Spends or clears one action, bonus action or reaction, or marks what a turn allows once. */
  | TargetedEventBase<'setSpend', { kind: string; used: boolean;
      /** The server alone writes it: filed under the turn being played, not the combatant's own. */
      thisTurn?: true;
      /** A spell of level 1+ took this mark. Set by the server only. */
      levelled?: true;
      /** Every request says what its sender saw. Absent on what the server adds to another request. */
      seen?: SpendSeen;
      /** The server alone writes it. */
      on?: string }>
  // Request only, alone in its request. The cost is taken from the sheet in the same transaction.
  | TargetedEventBase<'useReaction', ReactionRequest>
  /** Request only. Neither the chosen form nor its cost is part of the public operation. */
  | TargetedEventBase<'useDruid', { command: Extract<PcSheetCommand, { kind: "druid" }> }>
  /** Request only. Expand the private choice into ordinary board events under the sheet lock. */
  | TargetedEventBase<'useArtificer', { command: Extract<PcSheetCommand, { kind: "artificer" }> }>
  /** The board replays the public consequences only. Spell choices stay on the bound sheet. */
  | TargetedEventBase<'useWizard', { command: WizardLiveCommand }>
  /** Request only. A cast from the sheet or from an item, which marks what it takes of the turn. `quarryId`: whom Hunter's Mark
   * goes on. `replaces`: the concentration the player saw ending, on a cast that takes the place of the caster's mark. */
  | TargetedEventBase<'useCast', { command: Extract<PcSheetCommand, { kind: "cast" | "castItem" }>; quarryId?: number; replaces?: HeldConcentration;
      /** What it takes of the turn, and what the sender saw of that. */
      spends?: SpendChoice }>
  /** Request only. Turns points into a slot, a slot into points, or one counter into a use of another. `spends`: what it takes of
   * the turn and what the sender saw of that, null for nothing. */
  | TargetedEventBase<'useTrade', { command: PcTradeCommand; spends: SpendChoice | null }>
  /** Replay only, and changes nothing on the board: a trade that marks nothing is a record too. Players never receive it. */
  | TargetedEventBase<'sheetTrade'>
  /** Request only. Moves the caster's own mark once its quarry has fallen. It costs no slot and no use. */
  | TargetedEventBase<'moveMark', { applicationId: number; quarryId: number; spends: SpendChoice }>
  // Replay only. Spends the reaction. `use` is absent for someone players cannot see: the operation reaches every client.
  | TargetedEventBase<'namedReaction', { use?: ReactionUse; levelled?: true }>
  | GlobalEventBase<'addEntity', { templateId: number, name: string, hp: number, currentHp?: number, hidden?: boolean }>
  | GlobalEventBase<'markSecondaryPc', { templateId: number }>
  // Request only. The server expands these before replay.
  | GlobalEventBase<'addParty', Record<string, never>>
  | GlobalEventBase<'effect', ApplicationIntent>
  | GlobalEventBase<'history', HistoryPreview>
  // Request only. Its private answers stay on the server; the hits it causes replay as `damage`.
  | GlobalEventBase<'reviewDamage', DamageRequest>
  | GlobalEventBase<'useAction', import('../useAction/types.js').UseActionRequest>
  | GlobalEventBase<'roster', { expectedVersion: number; command: RosterRequest }>
  // Replay only. Resolved applications include server-assigned identities and cascades.
  | GlobalEventBase<'effectChange', ApplicationReplay>
  // Replay only. The processor passes resolved changes to the shared roster transition.
  | GlobalEventBase<'rosterChange', ResolvedRosterChange>
  // Replay only. The server derives the changes from locked history.
  | GlobalEventBase<'restoreCombat', CombatRestore>
  | TargetedEventBase<'setConditions', { conditions: DnD5eCombatCondition[]; exhaustion?: number }>
  // Replay only. The server derives this from locked carry.
  | TargetedEventBase<'seedPcVitals', {
      carryRevision: number;
      vitals?: Pick<DnD5eEntityState, "maxHp" | "currentHp" | "tempHp" | "conditions" | "exhaustion">;
      hpTypedOver?: DnD5eEntityState["hpTypedOver"];
    }>
  | TargetedEventBase<'setHidden', { hidden: boolean }>
  | GlobalEventBase<'removeEntity', { instanceId: number;
    /** Set by the server on the recorded removal. Older records have none. */
    name?: string }>
  | GlobalEventBase<'startCombat', { openingHp?: OpeningHp;
    /** Set by the server on the recorded Start. Older records sort a blank like a zero. */
    blanksLast?: true }>
  | GlobalEventBase<'endCombat', { review?: string;
    /** Set by the server on the recorded End. Older records have none. */
    identities?: Record<number, RecordedIdentity> }>
  | GlobalEventBase<'advanceTurn', TurnAdvance>
  /** The GM's private schedule. */
  | GlobalEventBase<'schedule', ScheduleCommand>
  /** Replay only. Ends an operation that left everything as it was that the whole table sees: a trade that marked nothing, and
   * taking one back. Everybody gets it, and it says nothing of what was done. */
  | GlobalEventBase<'privateWork', Record<string, never>>
  // Replay only. What an encounter template planned, in the operation that adds its combatants.
  | GlobalEventBase<'remindersPlanned', { plans: ReminderPlan[] }>
  // Replay only. Follows the turn start that passed them, in the same operation.
  | GlobalEventBase<'remindersDue', RemindersDue>
  // Replay only, including operations recorded before turn guards.
  | GlobalEventBase<'nextTurn', Record<string, never>>
  | GlobalEventBase<'resetEncounter', { review?: string }>
  | TargetedEventBase<'damage', { source?: CombatEventSource; amount: number }>
  | TargetedEventBase<'heal', { source?: CombatEventSource; amount: number }>
  | TargetedEventBase<'setHp', { hp: number }>
  /** A creature's own maximum in a fight, without what runs on it. Nothing is healed by it. */
  | TargetedEventBase<'setMaxHp', { hp: number }>
  // `source`: whoever killed outright without damage. The server alone writes it.
  | TargetedEventBase<'setCurrentHp', { source?: CombatEventSource; hp: number }>
  | TargetedEventBase<'setTempHp', { source?: CombatEventSource; tempHp: number;
    /** The GM puts a mistaken balance right. It is no grant, so no combat event is recorded. Absent on every grant. */
    correction?: true }>
  /** For this fight. Null goes back to what is worked out. */
  | TargetedEventBase<'setArmorClass', { ac: number | null }>
  | TargetedEventBase<'setInitiative', { initiative: number }>;

export type EntityEvent = Exclude<Extract<DnD5eEncounterEvent, { values: { targetId: number } }>, { type: 'useReaction' | 'useWizard' | 'useCast' | 'useTrade' | 'moveMark' | 'useDruid' | 'useArtificer' }>;
export type GlobalEvent = Exclude<DnD5eEncounterEvent, EntityEvent | { type: 'useReaction' | 'useWizard' | 'useCast' | 'useTrade' | 'moveMark' | 'useDruid' | 'useArtificer' | 'addParty' | 'history' | 'reviewDamage' | 'useAction' | 'roster' | 'rosterChange' | 'effect' | 'effectChange' }>;

export function isEntityEvent(e: DnD5eEncounterEvent): e is EntityEvent {
  return 'targetId' in e.values && e.type !== 'useReaction' && e.type !== 'useWizard' && e.type !== 'useCast' && e.type !== 'useTrade' && e.type !== 'moveMark' && e.type !== 'useDruid' && e.type !== 'useArtificer';
}

export type GlobalHandlerMap = {
  [K in GlobalEvent['type']]: (
    state: DnD5eEncounterState, 
    e: Extract<GlobalEvent, { type: K }>
  ) => void;
}

export type EntityHandlerMap = {
  [K in EntityEvent['type']]: (
    state: DnD5eEncounterState, 
    entity: DnD5eEntityState, 
    e: Extract<EntityEvent, { type: K }>
  ) => void;
}

export type PartialEntityHandlerMap = Partial<EntityHandlerMap>;
