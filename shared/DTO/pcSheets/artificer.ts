import type { ItemCategory, ItemRarity } from "shared/domain/dnd5e/item.js";
import type { PcClassId, PcFeatureChoice, PcInventoryRowId, PcPoolId, PcSheetCommand, PcSpell, PcSpellId } from "./types.js";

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
  hitDiceSpent?: number;
  repairs?: number;
  modifications?: Modification[];
  spellLevel?: number;
  size?: "Small" | "Tiny";
  carried?: boolean;
}

export interface ArtificerCast {
  /** Carried object identity, or a standard tool the player confirms they hold. */
  focus: string;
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
  stored?: { rowId: PcInventoryRowId; spell: Omit<ArtificerSpell, "id"> };
  storedToday?: true;
  cantripChanged?: true;
  armor?: PcInventoryRowId | null;
  modelChanged?: true;
  armorAbility?: ArmorAbility;
  firearm?: PcInventoryRowId;
  carved?: true;
  maps?: string[];
  mapped?: true;
  companions?: ArtificerCompanion[];
  builtDefender?: true;
  refueled?: PcInventoryRowId[];
  toolForms?: { rowId: PcInventoryRowId; itemId: number; form: string }[];
  /** The dawn use belongs to the individual tool. Its cantrip may already have ended. */
  toolUses?: { rowId: PcInventoryRowId; itemId: number; cantrip?: PcSpell }[];
  project?: {
    name: string; itemId?: number; hours: number; worked: number; costCp: number; scroll?: PcSpellId;
    assistants: number; tool: string; supplied?: true;
  };
}

type Tools = { tools: true };
type Touch = { rowId: PcInventoryRowId };
type Slot = { slot: PcPoolId };
export type ArtificerAction =
  | ({ type: "sharpener" | "repel" | "dazzle" } & Touch)
  | { type: "guardianPull" }
  | ({ type: "shapeTool"; form: string } & Touch)
  | ({ type: "borrowCantrip"; spellId: number } & Touch)
  | ({ type: "tinker"; item: string } & Tools)
  | ({ type: "replicate"; plan: string; itemId: number; attune?: true; prerequisiteMet?: true } & Tools)
  | ({ type: "transmute"; plan: string; itemId: number } & Touch)
  | ({ type: "charge" } & Slot & Touch)
  | ({ type: "drain" } & Touch)
  | ({ type: "refuel" } & Slot & Touch)
  | { type: "cheatDeath"; rows: PcInventoryRowId[]; notKilled: true }
  | { type: "death"; expiry: { rowId: PcInventoryRowId; days: number }[] }
  | { type: "day" }
  | ({ type: "store"; spellId: number } & Touch)
  | { type: "useStored" }
  | { type: "prepare"; changes: { from: PcSpellId; spellId: number }[] }
  | { type: "swapCantrip"; from: PcSpellId; spellId: number }
  | ({ type: "elixir"; effect: Elixir; slot?: PcPoolId; roll?: number } & Tools)
  | ({ type: "drink"; self?: true; healing?: number } & Touch)
  | ({ type: "armor" | "firearm" } & Touch & Tools)
  | { type: "armorAbility"; ability: ArmorAbility }
  | ({ type: "maps"; holders: string[] } & Tools)
  | ({ type: "createCompanion"; kind: Exclude<ArtificerCompanion["kind"], "homunculus">; slot?: PcPoolId; modifications?: Modification[];
       size?: "Small" | "Tiny"; carried?: boolean; twin?: true; secondSlot?: PcPoolId; secondSize?: "Small" | "Tiny"; secondCarried?: boolean } & Tools)
  | { type: "companion"; index: number; operation: "damage" | "heal" | "lightning" | "repair" | "repairOther" | "repairServant" | "dismiss" |
       "detonate" | "transfer" | "revive" | "hitDie"; amount?: number; slot?: PcPoolId; withinHour?: true }
  | { type: "craft"; itemId?: number; scroll?: PcSpellId; assistants: number; tools: true; materials: true; useBase?: PcInventoryRowId; tool: string }
  | { type: "work"; hours: number; materials: true }
  | { type: "abandon" };
