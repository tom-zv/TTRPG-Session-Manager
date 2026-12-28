import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { BuriedTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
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
export type PcDruidConstellation = "archer" | "dragon" | "chalice";
export type PcDruidEmanation = "self" | "ally" | "both";
export type PcDruidTotem = "bear" | "hawk" | "unicorn";
export type PcDruidOmen = "weal" | "woe";
export const PC_DRUID_LANDS = ["Arid", "Polar", "Temperate", "Tropical"] as const;
export type PcDruidLand = typeof PC_DRUID_LANDS[number];
export type PcDruidElement = "cold" | "fire" | "lightning" | "thunder";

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
  wait?: true;
}

export interface PcDruidShape {
  /** Known position, a Warcraft Circle Forms option or the feat's separately held snapshot. */
  form: PcDruidForm | "fluid" | "guardian";
  fluidAt?: number;
  guardianAt?: number;
  /** Public concentration linked after this casting. Zero denotes manual concentration. */
  boardLink?: number;
  /** Only the unspent grant from this Polymorph vanishes when it ends (2024 PHB errata, p. 306). */
  guardianTemp?: true;
  /** Private checks for this particular Polymorph. Discard with the form. */
  concentrationSaves?: number[];
  hours: number;
  worn: PcInventoryRowId[];
  spell?: "prowl" | "roar";
}

export type PcDruidCallKind = "beast" | "fey" | "elemental" | "insect" | "plant" | "dinosaur"
  | "animals" | "minor" | "woodland" | "element" | "feySpirit" | "regrowth" | "tranquility";

/** Paid slot and caster statistics. The stat block and rolls are derived from the printed profile. */
export interface PcDruidCall {
  /** Play revision of this casting, including recasts with exactly the same choices. */
  at?: number;
  boardLink?: number;
  kind: PcDruidCallKind;
  choice: number;
  rank: number;
  attack: number;
  dc: number;
  modifier: number;
  proficiency: number;
  hp?: number;
  concentrationSaves?: number[];
  /** The initial Regrowth roll is pending until this is set. Count healing received, excluding overflow. */
  restored?: number;
  healedThisTurn?: true;
  treeHealing?: true;
  sickleHealing?: true;
  bondHealing?: true;
}

export interface PcDruidClock {
  effect: "shape" | "guardian" | "prowl" | "tree" | "sanctuary" | "sea" | "stars" | "totem" | "spores" | "cube"
    | "zombie" | "wildfire" | "summons" | "call";
  rounds: number;
  countedRound?: number;
}

/** Only the most recent paid cast of each spell. Target resolution stays with the table. */
export interface PcDruidStrikes {
  wrath?: { attack: number; dice: number; damage: number; range: number; advantage?: true; lastTurn?: true };
  moonfire?: { rank: number; dc: number };
  starfall?: { level: number; dc: number };
}

export interface PcDruidPlay {
  classId: PcClassId;
  known: PcDruidBeast[];
  replace?: true;
  shape?: PcDruidShape;
  /** An earlier running Wild Shape can outlast a Polymorph. */
  covered?: PcDruidShape;
  clocks?: PcDruidClock[];
  /** Initiative positions still counted for durations while the owner is in the grave. */
  buried?: BuriedTurn[];
  call?: PcDruidCall;
  strikes?: PcDruidStrikes;
  beastUses?: PcDruidBeastUse[];
  /** Kept until rest for undo. Only a matching active form changes the sheet. */
  fluid?: { at: number; beast: PcDruidBeast };
  guardian?: { at: number; beast: PcDruidBeast };
  dropped?: PcInventoryRowId[];
  familiar?: { beast: PcDruidBeast; hp: number; dismissed?: true };
  /** The extra slots have separate owners even in a multiclass caster's shared slot pool. */
  resurgenceSlot?: true;
  magicianSlot?: number;
  resurgenceUsed?: true;
  step?: true;
  primalStrike?: PcDruidElement;
  lunar?: true;
  sanctuary?: true;
  sea?: PcDruidEmanation;
  constellation?: PcDruidConstellation;
  starMap?: { form: number; held: boolean };
  omen?: PcDruidOmen;
  symbiosis?: "halo" | "cube";
  zombies?: number;
  spiritHp?: number;
  totem?: PcDruidTotem;
  summons?: { beast: PcDruidBeast; hp: number }[];
  /** Keep the creature snapshots for reversal. */
  summonsExpired?: true;
  tree?: true;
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
  | { kind: "leave" | "recoverGear" | "newTurn" | "endSpell" }
  | { kind: "passTime"; rounds: 10 | 100 | 600 }
  | { kind: "callHp"; hp: number }
  | { kind: "regrowth"; healing: number; bond?: true }
  | { kind: "tranquility"; bond?: true }
  | { kind: "finishStrike"; spell: keyof PcDruidStrikes }
  | { kind: "endCall" | "maintain" }
  | ({ kind: "beastUse"; recharge?: number } & PcDruidPart)
  | { kind: "summonTurn"; index: 0 | 1 | 2 | 3 }
  | { kind: "growl" | "hawk" | "halo" | "stepAttack" }
  | { kind: "companion"; beastId: number; slot?: PcPoolId }
  | { kind: "dismiss" | "recall" | "release" }
  | { kind: "companionHp" | "spiritHp"; hp: number }
  | { kind: "resurgence" | "restoreStep" | "primalWrath" | "regenerate"; slot: PcPoolId; keepTemp?: true }
  | { kind: "createSlot" }
  | { kind: "natureMagician"; uses: number }
  | { kind: "primalStrike"; element: PcDruidElement }
  | { kind: "step" | "lunar" | "sanctuary" | "endSanctuary" }
  | { kind: "landAid"; healing?: number }
  | { kind: "sea"; target: PcDruidEmanation }
  | { kind: "endSea" | "endStars" | "omen" }
  | { kind: "stars" | "switchStars"; constellation: PcDruidConstellation }
  | { kind: "starMap"; form: number; held: boolean }
  | { kind: "symbiosis"; keepTemp?: true }
  | { kind: "spread" | "stopSpread" | "endSpores" | "infest" | "loseZombie" }
  | { kind: "wildfire" | "endWildfire" | "revival" }
  | { kind: "cauterize"; healing?: number }
  | { kind: "totem"; spirit: PcDruidTotem; grantSelf?: true }
  | { kind: "endTotem" | "endSummons" | "hiddenPaths" }
  | { kind: "summons"; beasts: number[] }
  | { kind: "summonHp"; index: number; hp: number }
  | { kind: "balm"; dice: number; self?: { roll: number; keepTemp?: true } }
  | { kind: "tree" | "innervate"; spellId: PcSpellId; slot: PcPoolId; self?: true; keepTemp?: true };
