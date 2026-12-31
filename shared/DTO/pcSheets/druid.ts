import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcClassId, PcInventoryRowId, PcPoolId, PcSheetCommand, PcSpellId } from "./types.js";

export type PcDruidCommand = Extract<PcSheetCommand, { kind: "druid" }>;

/** Only the picker refers to a live Compendium ID. Learned forms keep the character's own rules snapshot. */
export interface PcDruidBeastChoice {
  id: number;
  /** Older Wild Shape snapshots contain only Beasts. The feat also permits Humanoids and Monstrosities. */
  creatureType?: string;
  name: string;
  source: string;
  cr: number;
  handbook: boolean;
  ac: number;
  hp: number;
  size: string;
  speeds: DnD5eEntityDetails["speeds"];
}

export interface PcDruidBeast extends Omit<PcDruidBeastChoice, "id">, Pick<DnD5eEntityDetails,
  "abilityScores" | "hpFormula" | "skills" | "saves" | "senses" | "traits" | "actions" | "spellcasting"
  | "resistances" | "immunities" | "conditionImmunities" | "vulnerabilities" | "passivePerception"> {}

export type PcDruidForm = number | "cat" | "bear";
export type PcDruidOmen = "weal" | "woe";
export const PC_DRUID_LANDS = ["Arid", "Polar", "Temperate", "Tropical"] as const;
export type PcDruidLand = typeof PC_DRUID_LANDS[number];
/** A number refers to one of the four Faithful Summons, even for four copies of one Beast. */
export type PcDruidActor = "form" | "familiar" | 0 | 1 | 2 | 3;
export interface PcDruidPart {
  actor: PcDruidActor;
  part: "action" | "trait";
  index: number;
}
export interface PcDruidBeastUse extends PcDruidPart {
  /** Keep a known form's expended uses across changing away and back. */
  form?: number | "guardian" | "fluid";
  spent: number;
  daily?: true;
}

export interface PcDruidShape {
  /** Known position, a Warcraft Circle Forms option or the feat's separately held snapshot. */
  form: PcDruidForm | "fluid" | "guardian";
  fluidAt?: number;
  guardianAt?: number;
  worn: PcInventoryRowId[];
}

export type PcDruidCalledKind = "beast" | "fey" | "elemental" | "insect" | "plant" | "dinosaur";

/** The body a summoning spell called: its paid slot and the caster's numbers. The stat block follows from the printed profile. */
export interface PcDruidCalled {
  kind: PcDruidCalledKind;
  choice: number;
  rank: number;
  attack: number;
  dc: number;
  proficiency: number;
  hp: number;
}


export interface PcDruidPlay {
  classId: PcClassId;
  known: PcDruidBeast[];
  replace?: true;
  shape?: PcDruidShape;
  /** One summoned spirit with a body of its own. */
  called?: PcDruidCalled;
  beastUses?: PcDruidBeastUse[];
  /** Kept until rest for undo. Only a matching active form changes the sheet. */
  fluid?: { at: number; beast: PcDruidBeast };
  guardian?: { at: number; beast: PcDruidBeast };
  dropped?: PcInventoryRowId[];
  familiar?: { beast: PcDruidBeast; hp: number; dismissed?: true };
  /** The extra slots have separate owners even in a multiclass caster's shared slot pool. */
  resurgenceSlot?: true;
  magicianSlot?: number;
  starMap?: { form: number; held: boolean };
  omen?: PcDruidOmen;
  spiritHp?: number;
  summons?: { beast: PcDruidBeast; hp: number }[];
}

export type PcDruidAction =
  | { kind: "receiveInnervate"; confirmed: true }
  | { kind: "releaseInnervate"; at: number; confirmed: true }
  | { kind: "guardian"; rowId: PcInventoryRowId; inventoryRevision: number; beastId: number; keepTemp?: true }
  | { kind: "fluidForm"; beastId: number; drop?: PcInventoryRowId[]; keepTemp?: true }
  | { kind: "shifting"; beasthide?: number; keepTemp?: true }
  | { kind: "learn"; beastId: number; replace?: number; dmApproved?: true }
  | { kind: "shape"; form: PcDruidForm; worn?: PcInventoryRowId[]; drop?: PcInventoryRowId[]; keepTemp?: true;
      spell?: { spellId: PcSpellId; slot: PcPoolId } }
  | { kind: "leave" | "recoverGear" | "endCalled" }
  | { kind: "calledHp"; hp: number }
  | ({ kind: "beastUse"; recharge?: true } & PcDruidPart)
  | { kind: "companion"; beastId: number; slot?: PcPoolId }
  | { kind: "dismiss" | "recall" | "release" }
  | { kind: "companionHp" | "spiritHp"; hp: number }
  | { kind: "resurgence" | "restoreStep"; slot: PcPoolId }
  | { kind: "createSlot" }
  | { kind: "natureMagician"; uses: number }
  | { kind: "starMap"; form: number; held: boolean }
  | { kind: "wildfire" | "endWildfire" | "endSummons" }
  | { kind: "summons"; beasts: number[] }
  | { kind: "summonHp"; index: number; hp: number }
  | { kind: "innervate"; spellId: PcSpellId; slot: PcPoolId; self?: true };
