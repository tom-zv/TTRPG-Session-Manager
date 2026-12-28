import type { ItemCategory, ItemRarity } from "shared/domain/dnd5e/item.js";
import type { BUILT_IN_VOCABULARY } from "../dnd5eLibrary/types.js";
import type { PcClassId, PcFeatureChoice, PcInventoryRowId, PcPoolId, PcSheetCommand, PcSpell, PcSpellId, PcSpellSourceId } from "./types.js";

export type PcArtificerCommand = Extract<PcSheetCommand, { kind: "artificer" }>;

/** Player-visible, concrete official printings. A family plan still needs a specific item when made. */
export interface ArtificerItem {
  id: number;
  name: string;
  source: string;
  category?: ItemCategory;
  rarity: ItemRarity;
  /** Named plan, or a row from one of the open categories. */
  plans: string[];
  family?: string;
  attunement?: { prerequisite?: string; optional?: true };
  valueCp?: number;
  baseCostCp?: number;
  baseId?: number;
  baseName?: string;
  consumable?: true;
  martialRanged?: true;
  tool?: true;
  casts?: string[];
}

export type ArtificerSpellDetails = Pick<PcSpell, "details" | Extract<keyof PcSpell, "magic">>;

export interface ArtificerSpell extends ArtificerSpellDetails {
  id: number;
  name: string;
  level: number;
  source: string;
  concentration: boolean;
  ritual?: true;
}

export interface ArtificerOptions {
  items: ArtificerItem[];
  spells: ArtificerSpell[];
  preparations?: ArtificerSpell[];
  toolCantrips?: ArtificerSpell[];
}

export const ELIXIRS = ["Healing", "Swiftness", "Resilience", "Boldness", "Flight"] as const;
export type Elixir = typeof ELIXIRS[number];
export const MODIFICATIONS = ["Arcane Conduit", "Ferocity", "Bloated", "Gaunt", "Moist"] as const;
export type Modification = typeof MODIFICATIONS[number];
export const ARMOR_MODELS = ["Dreadnaught", "Guardian", "Infiltrator"] as const;
export type ArmorModel = typeof ARMOR_MODELS[number];
export type ArmorAbility = "int" | "usual" | "best";
export type ArmorTargetSize = typeof BUILT_IN_VOCABULARY.creatureSize[number];
export const CANNON_MODES = ["Flamethrower", "Force Ballista", "Protector"] as const;
export type CannonMode = typeof CANNON_MODES[number];
export type TempHpChoice = "keep" | "replace";

/** Never accepted from a gear edit. Lives with the individual copy, including after reordering. */
export type ArtificerCopy =
  | { kind: "replica"; plan: string; made: number; rarity: ItemRarity; armor: boolean; days?: number }
  | { kind: "tinker" }
  | { kind: "elixir"; effect: Elixir };

export interface ArtificerCompanion {
  kind: "defender" | "companion" | "cannon" | "homunculus";
  hp: number;
  tempHp?: number;
  hitDiceSpent?: number;
  repairs?: number;
  modifications?: Modification[];
  spellLevel?: number;
  size?: "Small" | "Tiny";
  carried?: boolean;
  mode?: CannonMode;
}

export const ROLL_BENEFITS = [
  "Alchemical Savant", "Alchemical Eruption", "Arcane Firearm", "Arcane Conduit", "Guided Precision",
  "Lightning Launcher", "Boldness", "Awareness",
] as const;
export type ArtificerBenefit = typeof ROLL_BENEFITS[number];
export const ROLL_EFFECTS = [
  "Healing", "Acid damage", "Fire damage", "Poison damage", "Spell damage", "Evocation damage", "Necromancy damage", "Faerie Fire hit",
] as const;
export type RollEffect = typeof ROLL_EFFECTS[number];
export interface ArtificerCast {
  /** Carried object identity, or a standard tool the player confirms they hold. */
  focus: string;
  conduit?: true;
}

export interface ArtificerState {
  /** Class instance owning these choices, independent of total character level. */
  classId: PcClassId;
  /** Choices made as part of finishing a rest, even if the product is subsequently lost. */
  rest?: "short" | "long";
  made?: { plan: string; armor: boolean }[];
  exchanged?: { level: number; slot: string; before: PcFeatureChoice[] }[];
  cleared?: { slot: string; before: PcFeatureChoice[] }[];
  drainedSlot?: 1 | 2;
  stored?: { rowId: PcInventoryRowId; spell: Omit<ArtificerSpell, "id">; usedThisTurn?: true };
  storedToday?: true;
  cantripChanged?: true;
  armor?: PcInventoryRowId | null;
  stature?: "Large" | "Huge" | "unchanged";
  flight?: true;
  effects?: Elixir[];
  modelChanged?: true;
  armorAbility?: ArmorAbility;
  /** Named creatures affected until the start of the owner's next turn. */
  struck?: { model: "Guardian" | "Infiltrator"; targets: string[] };
  field?: number;
  /** Server only. On the first live change, remember the opening source. Null means the opening points were unrelated. */
  fieldOnReset?: number | null;
  firearm?: PcInventoryRowId;
  carved?: true;
  maps?: string[];
  mapped?: true;
  companions?: ArtificerCompanion[];
  builtDefender?: true;
  joltUsed?: true;
  turnBonuses?: ArtificerBenefit[];
  cast?: { spellId: PcSpellId; sourceId?: PcSpellSourceId; focus: string; revision?: number; jolt?: true; benefits?: ArtificerBenefit[] };
  refueled?: PcInventoryRowId[];
  litWeapons?: PcInventoryRowId[];
  toolForms?: { rowId: PcInventoryRowId; itemId: number; form: string }[];
  /** The dawn use belongs to the individual tool. Its effect may already have ended. */
  toolUses?: { rowId: PcInventoryRowId; itemId: number; grant?: { spell: PcSpell; hours: number } }[];
  project?: {
    name: string; itemId?: number; hours: number; worked: number; costCp: number; scroll?: PcSpellId;
    assistants: number; tool: string; supplied?: true;
  };
  last?: string;
}

type Tools = { tools: true };
type Touch = { rowId: PcInventoryRowId };
type Slot = { slot: PcPoolId };
export type ArtificerAction =
  | ({ type: "sharpener"; failedConcentration: true } & Touch)
  | ({ type: "repel"; hit: true; target: string; distance: number } & Touch)
  | ({ type: "dazzle"; hit: true; target: string; save?: number } & Touch)
  | ({ type: "dazzlingLight"; lit: boolean } & Touch)
  | ({ type: "windingPath"; occupiedThisTurn: true; distance: number } & Touch)
  | ({ type: "shapeTool"; form: string } & Touch)
  | ({ type: "borrowCantrip"; spellId: number } & Touch)
  | ({ type: "toolTime"; hours: number } & Touch)
  | ({ type: "tinker"; item: string } & Tools)
  | ({ type: "replicate"; plan: string; itemId: number; attune?: true; prerequisiteMet?: true } & Tools)
  | ({ type: "transmute"; plan: string; itemId: number } & Touch)
  | ({ type: "charge" } & Slot & Touch)
  | ({ type: "drain" } & Touch)
  | ({ type: "refuel" } & Slot & Touch)
  | { type: "cheatDeath"; rows: PcInventoryRowId[]; notKilled: true }
  | { type: "death"; expiry: { rowId: PcInventoryRowId; days: number }[] }
  | { type: "day" }
  | { type: "flash"; roll: number; target: string; teleport?: string }
  | ({ type: "store"; spellId: number } & Touch)
  | { type: "useStored" | "nextTurn" }
  | { type: "prepare"; changes: { from: PcSpellId; spellId: number }[] }
  | { type: "swapCantrip"; from: PcSpellId; spellId: number }
  | ({ type: "elixir"; effect: Elixir; slot?: PcPoolId; roll?: number } & Tools)
  | ({ type: "drink"; self?: true; healing?: number } & Touch)
  | ({ type: "armor" | "firearm" } & Touch & Tools)
  | { type: "defensiveField"; tempHp?: TempHpChoice }
  | { type: "armorPower"; model: "Dreadnaught" | "Infiltrator"; size?: "Large" | "Huge" | "unchanged" }
  | { type: "armorAbility"; ability: ArmorAbility }
  | { type: "demolish"; target: string; size: ArmorTargetSize; direction: "push" | "pull"; distance: number }
  | { type: "guardianPull"; target: string; inRange: true; save?: number; distance?: number; within5?: true }
  | { type: "armorHit"; model: "Guardian" | "Infiltrator"; target: string }
  | { type: "endEffect"; effect: Elixir | "Giant Stature" | "Perfected Flight" }
  | ({ type: "maps"; holders: string[] } & Tools)
  | { type: "haven"; holder: string; notKilled: true }
  | { type: "portal"; holder?: string }
  | ({ type: "createCompanion"; kind: Exclude<ArtificerCompanion["kind"], "homunculus">; slot?: PcPoolId; modifications?: Modification[];
       size?: "Small" | "Tiny"; carried?: boolean; twin?: true; secondSlot?: PcPoolId; secondSize?: "Small" | "Tiny"; secondCarried?: boolean } & Tools)
  | { type: "companion"; index: number; operation: "damage" | "heal" | "lightning" | "repair" | "repairOther" | "repairServant" | "dismiss" |
       "detonate" | "transfer" | "revive" | "hitDie" | "attack" | "rend" | "deflect" | "channel"; amount?: number; slot?: PcPoolId; withinHour?: true }
  | { type: "mendCannon"; index: number; roll: number; cast: ArtificerCast }
  | { type: "gaunt"; target: string; startsWithin10: true; save: number }
  | { type: "moist"; target: string; hitWithin10: true }
  | { type: "activate"; modes: CannonMode[]; second?: true; protector?: { roll: number; tempHp?: TempHpChoice }[];
      self?: { cannon: 1 | 2; tempHp?: TempHpChoice } }
  | { type: "jolt"; mode: "damage" | "healing"; target: string | { ally: "defender" | "homunculus" }; amount?: number }
  | { type: "newTurn"; own?: true }
  | { type: "bonus"; benefit: ArtificerBenefit; roll: number; dice?: number; effect?: RollEffect; ownTurn?: true; within120?: true }
  | { type: "joltToLife"; target: string; cast: ArtificerCast }
  | { type: "craft"; itemId?: number; scroll?: PcSpellId; assistants: number; tools: true; materials: true; useBase?: PcInventoryRowId; tool: string }
  | { type: "work"; hours: number; materials: true }
  | { type: "abandon" };
