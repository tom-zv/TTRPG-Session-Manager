import type { BuriedTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type {
  PcCastingPayment, PcClassId, PcConditionId, PcFeatureChoiceSelection, PcFeatureId, PcInventoryRowId,
  PcPlantGrowth, PcPoolId, PcRest, PcSpell, PcSpellId, PcSpellSourceId, PcTiming,
} from "./types.js";
import type { PaladinTrait } from "../../domain/encounters/dnd5e/pcPaladin/traits.js";

/** Table declarations. These never grant app privileges or authorize edits to another character. */
export type PaladinOathDecision =
  | { kind: "fall"; approved: true }
  | { kind: "correct"; mistaken: true }
  | { kind: "atone"; approved: true; demonstrated: true; deity: string; replacement: number }
  | { kind: "replaceTrial"; approved: true; replacement: number }
  | { kind: "trial"; completed: true };
/** Written by the server. Once a trial has been completed, a second fall cannot start another one. */
export interface PaladinAtonement {
  classId: PcClassId;
  deity: string;
  /** A hidden or deleted option loses its ID in the player's view, never its pending status. */
  trial?: number | "unavailable";
}

export const PALADIN_ELEMENTS = ["acid", "cold", "fire", "lightning", "thunder"] as const;
export type PaladinElement = typeof PALADIN_ELEMENTS[number];
export const PALADIN_CONDITIONS = ["Poisoned", "Blinded", "Charmed", "Deafened", "Frightened", "Paralyzed", "Stunned"] as const;
export type PaladinCondition = typeof PALADIN_CONDITIONS[number];

/** Distances and the circumstances of a roll are decisions at the table. A name never authorizes a write to another sheet. */
export interface PaladinTarget {
  name: string;
  feet: number;
}
export interface PaladinCast {
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  payment: PcCastingPayment;
}

export type SmiteRider =
  | { kind: "inspiring"; rolled: number; shares: (PaladinTarget & { self: boolean; hp: number; temporary?: "keep" | "replace" })[] }
  | { kind: "dao" }
  | { kind: "djinni"; feet: number; unoccupied: boolean; visible: boolean }
  | { kind: "efreeti"; second: PaladinTarget; visible: boolean }
  | { kind: "marid"; others: PaladinTarget[] };

export interface PaladinStrike {
  kind: "strike";
  hit: "melee" | "thrown" | "unarmed" | "ranged";
  target: string;
  foe: "creature" | "fiend" | "undead" | "object";
  critical: boolean;
  fromAttack?: true;
  cast?: PaladinCast;
  rider?: SmiteRider;
  /** The spell dice only, before mitigation. Radiant Strikes is separate. */
  radiant?: number;
}

export type PaladinMastery =
  | { kind: "Cleave" | "Graze" | "Sap" }
  | { kind: "Push"; feet: number; largeOrSmaller: boolean }
  | { kind: "Slow" | "Vex"; dealtDamage: boolean }
  | { kind: "Topple"; saved: boolean };

export interface PaladinAttack {
  kind: "attack";
  weapon: string;
  grip: "one" | "two" | "throw" | "shoot";
  mode: "normal" | "light" | "nick" | "cleave";
  target: PaladinTarget;
  result: "miss" | "hit" | "critical";
  /** Individual weapon dice only. Great Weapon Fighting never raises a spell or class die. */
  dice: number[];
  radiantRoll?: number;
  favorRoll?: number;
  mantleRoll?: number;
  mounted?: boolean;
  otherHeld?: boolean;
  object?: boolean;
  radiant?: boolean;
  otherCopy?: boolean;
  cleaveFeet?: number;
  mastery?: PaladinMastery;
  revision: number;
}

export interface PaladinAttacks {
  count: number;
  light?: string[];
  lightUsed?: boolean;
  loaded?: string[];
  cleave?: { weapon: string; first: string };
  cleaved?: boolean;
}
export interface PaladinMark {
  target: string;
  kind: "Sap" | "Slow" | "Vex";
  rounds: number;
}

export const STEED_TYPES = ["Celestial", "Fey", "Fiend"] as const;
export type SteedType = typeof STEED_TYPES[number];
export interface PaladinSteed {
  form: string;
  type: SteedType;
  rank: number;
  hp: number;
  riding: boolean;
  used: boolean;
  diceSpent: number;
  acted?: string;
}
export type HealingTarget =
  | { kind: "self" }
  | { kind: "board"; encounterId: number; instanceId: number; hp: number; max: number }
  | (PaladinTarget & { kind: "other"; bloodied: boolean; missing?: number });

export const LESSER_RESTORATION = ["Blinded", "Deafened", "Paralyzed", "Poisoned"] as const;
export const GREATER_RESTORATION = ["Charmed", "Petrified", "Exhaustion", "Curse",
  "Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma", "Hit Point maximum"] as const;
export type RestorationEffect = typeof LESSER_RESTORATION[number] | typeof GREATER_RESTORATION[number];
export type DiamondDust =
  | { kind: "table"; valueGp: number; consumed: true }
  | { kind: "carried"; rowId: PcInventoryRowId; revision: number };
export interface PaladinRestoration {
  kind: "restore";
  cast: PaladinCast;
  target: HealingTarget;
  effect: RestorationEffect;
  /** A particular persistent instance if the sheet records the effect. */
  conditionId?: PcConditionId;
  attunement?: { rowId: PcInventoryRowId; revision: number; cursed: true };
  /** Identifies one curse or reduction that has no corresponding condition on the sheet. */
  source?: string;
  dust?: DiamondDust;
  swift?: boolean;
}

export type HealingRecipient = HealingTarget | { kind: "steed"; feet: number };
export interface SpellRecipient {
  target: HealingRecipient;
  rolled: number;
  light?: number;
}
export type PaladinPrayerRest = Extract<PcRest, { kind: "short"; completed: true }>;
export type HealingCast =
  | { kind: "spellHeal"; cast: PaladinCast; targets: SpellRecipient[]; swift?: boolean; near?: boolean;
      center?: number; confirmed?: boolean; prayer?: PaladinPrayerRest }
  | { kind: "vitality"; recipient: SpellRecipient; near?: boolean };

export interface PaladinDuration {
  rounds: number;
  /** Board round when a duration was started or last counted. Absent off the board and for turn-based expiry. */
  countedRound?: number;
}

export interface PaladinEffect extends PaladinDuration {
  targets?: string[];
  weaponId?: string;
  detail?: string;
}

export const GROUP_CHANNELS = ["abjure", "wrath", "challenge", "presence", "will", "extraplanar", "control", "dreadful"] as const;
export type GroupChannel = typeof GROUP_CHANNELS[number];
export interface PaladinGroup {
  revision?: number;
  rule: GroupChannel;
  /** Champion Challenge has no fixed duration. */
  rounds?: number;
  countedRound?: number;
  dc?: number;
  targets: { name: string; pending: boolean }[];
}

export type ChannelAction =
  | { kind: "group"; rule: GroupChannel; targets: PaladinTarget[]; confirmed: boolean; cr?: number }
  | { kind: "resolve"; group: number; target: string; result: "saved" | "failed" | "end" }
  | { kind: "sacredWeapon"; held: boolean; weapon: string; weaponId?: string }
  | { kind: "vow"; target: PaladinTarget; visible: boolean }
  | { kind: "transfer"; target: PaladinTarget; dropped: boolean }
  | { kind: "athlete" }
  | { kind: "peace" }
  | { kind: "guided"; attack: number; undecided: boolean }
  | { kind: "tide"; confirmed: boolean; rolled: number; targets: PaladinTarget[]; self?: HealingTarget };

export const PALADIN_CAPSTONES = ["nimbus", "legend", "elder", "angel", "scion", "deliverance", "exalted", "invincible", "bulwark", "dread"] as const;
export type PaladinCapstone = typeof PALADIN_CAPSTONES[number];
export type CapstoneAction =
  | { kind: "capstone"; rule: PaladinCapstone; mode: "restore" | "activate"; slotId?: PcPoolId }
  | { kind: "swift"; cast: PaladinCast & { plantGrowth?: PcPlantGrowth } }
  | { kind: "legendHit"; missed: boolean }
  | { kind: "shadow"; target: PaladinTarget; result: "miss" | "hit" | "critical" }
  | { kind: "banish"; creature: string; damaged: boolean; saved: boolean; native: boolean }
  | { kind: "emissary"; creature: string; event: "aggression" | "hit" | "other"; damage?: number };

export type PaladinReaction =
  | { rule: "intercept"; target: PaladinTarget; visible: boolean; held: boolean; damage: number; roll: number }
  | { rule: "protect"; target: PaladinTarget; visible: boolean; held: boolean }
  | { rule: "gloriousDefense"; other?: PaladinTarget & { ac: number; visible: boolean }; attack: number; critical: boolean; inRange: boolean }
  | { rule: "legend"; roll: number; modifier: number }
  | { rule: "scion"; ally?: PaladinTarget; covered: boolean }
  | { rule: "relentless"; move: number }
  | { rule: "soul"; target: PaladinTarget; reach: number }
  | { rule: "rebuke"; damage: number; element: PaladinElement; roll: number; saved: boolean; apply: boolean }
  | { rule: "allegiance" | "guardian"; target: PaladinTarget; damage: number; apply: boolean }
  | { rule: "violent"; attacker: PaladinTarget; damage: number; saved: boolean }
  | { rule: "vigilant"; other?: PaladinTarget & { visible: boolean }; ability: "int" | "wis" | "cha"; roll: number };

export type TriggerAction =
  | { kind: "reaction"; reaction: PaladinReaction; triggered: boolean }
  | { kind: "sentinel"; target: HealingTarget; notKilled: boolean; incoming?: number }
  | { kind: "spirit"; target: HealingTarget; endInCombat: boolean; roll: number }
  | { kind: "scornful"; attacker: string; hit: boolean };

/** A catalog ID is a request. The server supplies the spell, ability, mastery labels and grant marks. */
export type PaladinChoice =
  | { kind: "prepare"; outgoing: PcSpellId; spellId: number }
  | { kind: "blessed"; outgoing: PcSpellId; spellId: number }
  | { kind: "arcane"; outgoing: PcSpellId; spellId: number }
  | { kind: "mastery"; weapons: string[] };

export interface PaladinState {
  buried?: BuriedTurn[];
  owner: PcClassId;
  attacks?: PaladinAttacks;
  marks?: PaladinMark[];
  hit?: Pick<PaladinStrike, "target" | "hit" | "critical" | "foe">;
  steed?: PaladinSteed;
  spells?: (PaladinDuration & { name: string; detail: string; focus?: boolean; pulse?: boolean; boardLink?: number; saves?: number[]; revision?: number })[];
  prayerUsed?: boolean;
  slotCast?: boolean;
  /** Set at End turn. The reaction remains spent through other creatures' turns. */
  offTurn?: boolean;
  /** Private. Corrections cannot rewind a newer turn or its allowance. */
  turnRevision?: number;
  slotRevision?: number;
  effects?: Partial<Record<PaladinTrait, PaladinEffect>>;
  groups?: PaladinGroup[];
  /** Oath of Redemption exclusions and successful saves against Mortal Bulwark. */
  excluded?: string[];
  protectedFromBanishment?: (PaladinDuration & { name: string })[];
  thisTurn?: PaladinTrait[];
  rest?: { level: number; prepare: boolean; mastery: boolean };
  styleLevels?: Partial<Record<"blessed" | "arcane", number>>;
  /** Server only. Undo of the level can restore a prior spell even if its catalog link is now hidden. */
  styleUndo?: { rule: "blessed" | "arcane"; level: number; featureId: PcFeatureId; replacement: number; spell: PcSpell; pick: PcFeatureChoiceSelection; mark: string }[];
  element?: PaladinElement;
  /** While in a different Paladin's aura, this is the save bonus chosen instead of this character's. */
  protection?: { name: string; bonus: number };
  /** Optional turn tracker for table play. Reactions on the board always use the encounter's own authority. */
  turn?: Partial<Record<Exclude<PcTiming, "other">, string>>;
  last?: { rule: PaladinTrait; title: string; lines: string[] };
}

export type WarcraftAction =
  | { kind: "consecrate"; cast: PaladinCast; swift?: boolean }
  | { kind: "consecration"; target: PaladinTarget; start: boolean; covered: boolean; rolled: number }
  | { kind: "divineShield"; cast: PaladinCast; incoming: number }
  | { kind: "guidedPrayer"; cast: PaladinCast; triggered: boolean; rolled: number; light?: number; near?: boolean };

export type PaladinAction = (
  | WarcraftAction
  | PaladinStrike
  | PaladinAttack
  | { kind: "grappleDamage"; target: string; rolled: number; start: boolean }
  | { kind: "removeMark"; target: string; property: PaladinMark["kind"] }
  | PaladinChoice
  | HealingCast
  | PaladinRestoration
  | ChannelAction
  | CapstoneAction
  | TriggerAction
  | { kind: "favor"; cast: PaladinCast }
  | { kind: "spellAura"; cast: PaladinCast; swift?: boolean }
  | { kind: "endSpell"; index: number }
  | { kind: "focusSave"; total: number }
  | { kind: "summon"; cast: PaladinCast; form: string; type: SteedType; feet: number; unoccupied: boolean; swift?: boolean }
  | { kind: "mount"; riding: boolean; feet: number }
  | { kind: "steedHp"; amount: number; change: "damage" | "heal" | "die" }
  | { kind: "steedFall"; total: number }
  | { kind: "steedCounter"; counter: "hitDie" | "ability"; change: "spend" | "restore" }
  | { kind: "riderDied" }
  | { kind: "bond"; restored: number; rank: number; feet: number }
  | { kind: "steedAction"; action: "Slam" | "Dash" | "Disengage" | "Dodge"; feet: number }
  | { kind: "touch"; target: HealingRecipient; feet: number; rolled: number }
  | { kind: "step"; feet: number; unoccupied: boolean }
  | { kind: "glare"; target: PaladinTarget; visible: boolean }
  | { kind: "hands"; target: HealingRecipient; hp: number; remove: PaladinCondition[]; light?: number }
  | { kind: "infusion"; radiant: number }
  | { kind: "element"; element: PaladinElement }
  | { kind: "protection"; from?: { name: string; bonus: number } }
  | { kind: "turn"; step: "start" | "end" | "stop" }
  | { kind: "end"; effect: PaladinTrait }
  | { kind: "sense" }
  | { kind: "beacon"; ally: PaladinTarget }
) & { devout?: PcPoolId };
