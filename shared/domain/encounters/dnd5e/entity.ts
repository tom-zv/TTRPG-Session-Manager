import type { CreatureCatalog } from "./catalog.js";
import type { Affiliation } from "./combat/rosterTypes.js";
import type { PcCondition } from "shared/DTO/pcSheets/types.js";
import type { CompendiumGmState } from "../../compendiumScope.js";
import type { ActionUse } from "../../dnd5e/actionUse.js";
import { CoreEntity } from "../coreEntity.js";
import type { EntitySettings } from "./settings.js";
import type { PublicIdentity } from "./publicIdentity.js";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import type { PrintedDetails } from "./printedDetails.js";

export interface DamageModifier {
  damageType: string;
  conditionNote?: string;
  /** The active effect that gives it. On a board only, never stored. */
  sourceLabel?: string;
}

export interface ConditionImmunity {
  conditionName: string;
  conditionNote?: string;
  /** As with `DamageModifier`. */
  sourceLabel?: string;
}

export interface EntityTrait {
  name: string;
  description: string;
  /** What it leaves on the board. Taken out of a stat block that a player reads. */
  use?: ActionUse;
  sortOrder?: number;
}

export interface EntityAction {
  name: string;
  description: string;
  use?: ActionUse;
  actionType: string;
  sortOrder?: number;
}

// Usage-based spellcasting frequencies, in stat block display order (5etools keys).
export const SPELL_FREQUENCIES = [
  "constant",
  "will",
  "rest",
  "restLong",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "recharge",
  "charges",
  "legendary",
  "ritual",
] as const;
export type SpellFrequency = typeof SPELL_FREQUENCIES[number];

// Frequencies whose groups carry no count (the spell list is not limited per period).
export const UNCOUNTED_SPELL_FREQUENCIES: readonly SpellFrequency[] = ["constant", "will", "ritual"];

// Where a spellcasting block is listed on the stat block; undefined means its own "Spellcasting" section.
export const SPELLCASTING_DISPLAYS = ["trait", "action", "bonus action", "reaction", "legendary"] as const;
export type SpellcastingDisplay = typeof SPELLCASTING_DISPLAYS[number];

export interface SpellEntry {
  spellId?: number;         // the catalog spell, when known; the server sets it on stat blocks
  name: string;
  source?: string;          // source book, e.g. 'XPHB'
  note?: string;            // e.g. 'level 5 version', 'self only'
}

// Spell slots and spells for one spell level (0 = cantrips)
export interface SpellcastingLevel {
  level: number;
  slots?: number;
  lowerLevel?: number;      // pact magic: slots cover lowerLevel..level
  spells: SpellEntry[];
}

export interface SpellFrequencyGroup {
  frequency: SpellFrequency;
  // Meaning depends on frequency: uses per period (daily, rest, charges...),
  // or lowest recharge roll (recharge 5 = 5-6). For legendary it is uses, always 1.
  count?: number;
  each?: boolean;           // count applies to each spell ('1/day each')
  spells: SpellEntry[];
}

// Represents a complete spellcasting ability
export interface EntitySpellcasting {
  name: string;
  displayAs?: SpellcastingDisplay;
  ability?: string;        // spellcasting ability: 'int', 'wis', 'cha'
  saveDc?: number;
  spellAttackBonus?: number;
  descriptions: string[];
  hideSpellList?: boolean; // the descriptions already name the spells
  // slot-based spellcasting
  levels?: SpellcastingLevel[];
  // usage-based spellcasting, in display order
  frequencyGroups?: SpellFrequencyGroup[];
}

export const isSpellFrequency = (value: unknown): value is SpellFrequency =>
  typeof value === "string" && (SPELL_FREQUENCIES as readonly string[]).includes(value);

export const isSpellcastingDisplay = (value: unknown): value is SpellcastingDisplay =>
  typeof value === "string" && (SPELLCASTING_DISPLAYS as readonly string[]).includes(value);

/** A `creatureSize` vocabulary term (shared/DTO/dnd5eLibrary/types.ts); the GM can add terms. */
export type DnD5eEntitySize = string;

/** Where a record stands against its import: untouched, edited in the app, or authored in the app. */
export type EntityOrigin = "imported" | "edited" | "homebrew";

/** Where the book says a creature lives, what it hoards and its group, as upstream codes ("planar, abyss"). */
export interface EntityClassification {
  habitat?: string[];
  treasure?: string[];
  group?: string[];
}

export interface DnD5eEntityDetails extends CoreEntity {
  /** Effective encounter glyph. Never a portrait URL. */
  iconKey?: string;
  /** GM only, independent of the stat block and classification. */
  catalog?: CreatureCatalog;
  settings?: EntitySettings;
  role: 'pc' | 'npc' | 'creature';
  creatureType?: string;   // 5etools type: 'beast', 'humanoid', 'fiend', etc.
  typeTags?: string[];     // 5etools type.tags: ['elf'], ['shapechanger']
  cr?: string;
  ac: number;
  hp: number;
  hpFormula?: string;      // e.g. '6d10 + 12'
  /** The printed lines shown in place of numbers (printedDetails.ts). On a player character only the Initiative of its sheet. */
  printedDetails?: PrintedDetails;
  speeds: { [key: string]: number }; // e.g., { walk: 30, fly: 40, swim: 20 }
  size: DnD5eEntitySize;
  alignment: string;
  abilityScores: {
    str: number;
    dex: number;
    con: number;
    int: number;
    wis: number;
    cha: number;
  };
  saves?: { [key: string]: string };   // e.g. { str: '+6', con: '+4' }
  skills?: { [key: string]: string };  // e.g. { perception: '+3' }
  passivePerception?: number;
  senses?: string[];
  languages?: string[];
  resistances?: DamageModifier[];
  immunities?: DamageModifier[];
  vulnerabilities?: DamageModifier[];
  conditionImmunities?: ConditionImmunity[];
  traits?: EntityTrait[];
  actions?: EntityAction[];
  spellcasting?: EntitySpellcasting[];
  legendaryActionCount?: number;
  legendaryHeader?: string[];
  /** The source code (shared/DTO/dnd5eLibrary/types.ts). A write may set it; an unknown code registers a homebrew source. */
  source: string;
  /** Read-only provenance; writes ignore it. */
  page?: number;
  /** Compendium and GM reads of an imported entity; writes ignore it and copies have none. */
  classification?: EntityClassification;
  /** Has an import identity, so a 5etools re-import matches this row. */
  imported: boolean;
  /** An imported entity saved in the app. Re-imports skip it unless forced. */
  locallyEdited: boolean;
  /**
   * Derived: `imported`, `edited` (imported and saved in the app) or `homebrew`. Every server answer
   * carries it; it is optional only so existing fixtures that build an entity by hand still compile.
   */
  origin?: EntityOrigin;
  /** The entity this one was duplicated from; GM reads only. */
  derivedFromId?: number;
  /** Upstream commit or input hash of the last import that touched the row; GM reads only. */
  importRevision?: string;
  /**
   * Where a player character's passive Perception comes from; read-only, in the GM's whole-entity answers only.
   * `automatic` is what its sheet gives without a typed number, feats and worn items included.
   */
  passivePerceptionState?: { typed: boolean; automatic: number };
}

// Summary types for lightweight list display
export interface DnD5eEntitySummary {
  templateId: number;
  name: string;
  role: 'pc' | 'npc' | 'creature';
  hp: number;
  /** The book gives a rule for the hit points, so `hp` is only what an encounter starts from. */
  hpByRule?: boolean;
  cr?: string;
  creatureType?: string;
  size: DnD5eEntitySize;
  /** An NPC with the entity setting `compendium.featured`; false for every other role. */
  featuredNpc: boolean;
  source: string;
  imported: boolean;
  locallyEdited: boolean;
  /** GM reads: campaigns and visibility in the read's campaign. */
  gm?: CompendiumGmState;
}

export interface DnD5eCombatCondition {
  name: string;
  duration: number | null;
  startedOnRound: number | null;
  /** Explicit between-encounter effect; round-limited conditions never carry. */
  carry?: PcCondition;
}

/** The GM's recorded choice for one copy that has a public name. */
export interface PublicIdentityChoice {
  /** False only after a deliberate reveal, which may keep the nickname. */
  disguised: boolean;
  /** Catalog key of the art players see while disguised. Missing means the plain token. */
  icon?: string;
}

export interface DnD5eEntityState {
  privateLabel?: string;
  copyNumber?: number;
  /** Missing on legacy labels whose origin was not recorded. */
  displayNameSource?: "automatic" | "explicit";
  /** Missing until the GM decides. Read it through `publicIdentities`, which protects a public name without one. */
  publicIdentity?: PublicIdentityChoice;
  affiliation?: Affiliation;
  /** Set once the GM moves the member to another side. Without it `enemy` may only be the default an add
   * or an old save gives everyone outside the party. */
  affiliationSource?: "explicit";
  /** Missing on legacy saves, where even a zero was an entered initiative. */
  initiativeEntered?: boolean;
  inReserve?: boolean;
  /** Carry revision used to stage this PC. Reset discards the baseline. */
  pcCarryRevision?: number;
  /** In setup: what Start would have used when the GM typed other HP while another fight held the PC. The typed HP
   * stays for as long as Start would still use this. */
  hpTypedOver?: Pick<DnD5eEntityState, "currentHp" | "maxHp" | "tempHp">;
  exhaustion?: number;
  /** An Armor Class that the GM typed for this fight. It stands in place of what is worked out, which stays visible. */
  typedAc?: number;
  inGrave: boolean;
  /** Only while in the grave. Missing on a member buried before the server recorded it. */
  burial?: BurialFacts;
  /** Not shown to players. The GM sees and runs it as usual. */
  hidden: boolean;
  // runtime combat state
  instanceId: number; // Unique ID for this entity instance in the encounter
  templateId: number; // Reference to the base entity details
  displayName?: string;
  group?: number;
  initiative: number;
  maxHp: number; 
  currentHp: number;
  tempHp: number;
  isConcentrating: boolean;
  deathSaveSuccesses: number;
  deathSaveFailures: number;
  /** Stabilized at zero HP. Older boards kept the three successful saves instead. */
  stable?: true;
  /** The occurrence of their own latest turn, 0 before the first. What they spend is filed under it. */
  lastStart: number;
  conditions: DnD5eCombatCondition[] | null;
}

export function isStable(member: Pick<DnD5eEntityState, "currentHp" | "stable" | "deathSaveSuccesses" | "deathSaveFailures">) {
  return member.currentHp === 0 && member.deathSaveFailures < 3 && (member.stable === true || member.deathSaveSuccesses >= 3);
}

/** What put a member in the grave, written by the server alone. */
export interface BurialFacts {
  /** The board version of the operation that did it, which is how Activity names its row. */
  version: number;
  /** Missing outside a running fight, which has no rounds and no Activity row. */
  round?: number;
  /** The zero HP rule moved it as part of the hit. Otherwise the GM did. */
  automatic: boolean;
}

// Full entity type - combines details + state 
export interface DnD5eEntity extends DnD5eEntityDetails, DnD5eEntityState {
  /** Set on a player's board only. While it is disguised the details above hold no trace of the creature. */
  identity?: PublicIdentity;
  /** What `ac` is made of, where this viewer may know it. Only in a running fight. */
  armorCard?: StatCard;
  liveSpeeds?: Record<string, number>;
  speedCard?: import("../../dnd5e/speed.js").SpeedCard;
  /** The maximum in use, with what runs on them. `maxHp` stays their own. Read it through `fullHpOf`. */
  fullHp?: number;
  /** What it is made of, where this viewer may know it and something changes it. */
  hpCard?: StatCard;
  /** For the GM: the one copy of a character whose Hit Points go home to its sheet. */
  ownsSheet?: true;
  /** What the board adds to a creature's attacks, for whoever runs it. A character's stand on its sheet. */
  hits?: HitReason[];
  rolls?: import("./combat/rollsNow.js").BoardRolls;
}

/** The maximum that healing stops at and that everybody reads. */
export const fullHpOf = ({ maxHp, fullHp }: Pick<DnD5eEntity, "maxHp" | "fullHp">) => fullHp ?? maxHp;

/** Damage consumes temporary HP before it reduces current HP. */
export function applyDamage({ currentHp, tempHp }: { currentHp: number; tempHp: number }, amount: number) {
  const absorbed = Math.min(tempHp, amount);
  return { currentHp: Math.max(0, currentHp - (amount - absorbed)), tempHp: tempHp - absorbed };
}
