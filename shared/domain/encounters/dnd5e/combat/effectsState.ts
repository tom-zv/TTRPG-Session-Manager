import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { EffectOverrides, EffectSnapshot } from "shared/DTO/effects/types.js";
import type { DnD5eCombatCondition } from "../entity.js";
import type { SlotId } from "./rosterTypes.js";
import type { BuriedTurn, EffectClock } from "./timing.js";

export type ApplicationSource = number | "manual" | "environment";
export type SpellRider = "bladeWard" | "chillTouch" | "viciousMockery" | "guidingBolt" | "shockingGrasp" | "armsOfHadar"
  | "blindnessDeafness" | "colorSpray" | "rayOfSickness" | "hex" | "deathWard";

export interface EffectRecipient {
  readonly id: number;
  instanceId: number;
  /** At Start, wait for both participants to enter play. Parking a live effect only freezes it. */
  dormant?: true;
  /** Explicit edits only, with dynamic DCs frozen at the time of the edit. */
  overrides: EffectOverrides;
  /** Absent inherits the shared clock. Null explicitly selects manual duration. */
  clock?: EffectClock | null;
}

export interface EffectApplication {
  readonly id: number;
  revision: number;
  readonly preset?: { id: number; revision: number };
  source: ApplicationSource;
  /** Combatants that were the source before an edit. Its text can still name them, whatever tracks it now. */
  formerSources?: number[];
  /** The verified cast that put it here, set by the server alone. An edit keeps it. */
  readonly cast?: { name: "huntersMark"; printing: "revised" | "older" }
    | { name: SpellRider; printing: "revised" };
  /** A reviewed spell still has its original tracking. Clocks and saves also advance revision. */
  originalTracking?: true;
  /** Selected variant and resolved values only. No library ownership or sharing data. */
  snapshot: EffectSnapshot;
  /** Frozen on application. Older entries always included the standard implications. */
  impliedConditions?: false;
  clock: EffectClock | null;
  /** Turns still counted for a source or anchor in the grave. */
  buried?: BuriedTurn[];
  /** For sourceConcentrationEnds: the concentration held on application. Zero is manual concentration. */
  boundTo?: number;
  recipients: EffectRecipient[];
}

/** With the application, recipient, boundary and rule this identifies a save across a new forecast,
 * whose allocated IDs can move. */
export interface SaveTurn {
  /** Null for the passed turn of a buried combatant, or one that began before occurrences were stored. */
  occurrence: number | null;
  slotId: SlotId;
  round: number;
}

export interface PendingEffect {
  id: number;
  occurrenceId: number;
  revision: number;
  applicationId: number;
  recipientId: number | null;
  instanceId: number;
  reason: "repeat" | "concentration";
  save: EffectSnapshot["saves"][number];
  /** Which of the recipient's own rules asks for a repeat save, so that two equal rules stay two checks. Prompts from
   * before this was stored lack it. */
  saveIndex?: number;
  /** Repeat saves name the turn that asked. The same rule asks again at the member's other turn. */
  turn?: SaveTurn;
  status: "due" | "deferred";
}

/** A turn that asked for damage from an effect. Its ID tells two turns of one round apart. It goes with its effect. */
export interface DueDamage {
  id: number;
  applicationId: number;
  /** Whose turn it was. */
  instanceId: number;
  turn: SaveTurn;
  boundary: "start" | "end";
  /** That combatant was in the grave, so only its former position passed. */
  former?: true;
  /** Recipient rows of the application, as they stood then. */
  recipients: number[];
}

/** What came of one hit for one recipient. Only Reset clears it, so that its HP can be put back after the effect ended. */
export interface DamageSettlement {
  id: number;
  applicationId: number;
  /** Null for a hit of an effect without timing. Such a hit settles nothing. */
  dueId: number | null;
  recipientId: number;
  instanceId: number;
  /** The first ID of those settled together. */
  hitId: number;
  round: number;
  outcome: { kind: "hit"; amount: number; source: CombatEventSource } | { kind: "prevented" } | { kind: "none" };
}

/** The marked creature of a paid Hunter's Mark fell to 0 HP while the spell lasted. Healing does not take that back.
 * Apart from the application, so that what the clock or an edit does to it leaves the hit reversible. */
export interface MarkDrop {
  /** The application. */
  id: number;
  /** Null when nobody was acting. */
  turn: SaveTurn | null;
}

export interface LegacyCondition {
  id: number;
  instanceId: number;
  condition: DnD5eCombatCondition;
  clock: EffectClock | null;
}

export interface EffectsState {
  version: 1;
  /** One server allocation sequence across applications, recipients, legacy facts and prompts. */
  nextId: number;
  applications: EffectApplication[];
  pending: PendingEffect[];
  legacy: LegacyCondition[];
  manualConcentration: number[];
  /** Falling is a transition. Standing up clears this independently of its cause. */
  fallenProne: number[];
  /** Both are left out while empty. Boards and records from before they existed lack them. */
  dueDamage?: DueDamage[];
  settlements?: DamageSettlement[];
  /** Left out while empty, as the two above. */
  markDrops?: MarkDrop[];
}
