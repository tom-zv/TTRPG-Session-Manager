import type { BuriedTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type { DnD5eEntityDetails } from "../../domain/encounters/dnd5e/entity.js";
import type { SpellCastingUnit } from "../../domain/dnd5e/spell.js";
import type { PcClassId, PcInventoryRowId, PcPoolId, PcSheetCommand, PcSpellId } from "./types.js";

/** Saved with a catalog spell, never resolved from a typed name during play. */
export interface PcSpellFacts {
  school: string;
  castingUnit: SpellCastingUnit;
  rangeFeet?: number;
  damage: string[];
  attack?: true;
  save?: true;
  charm?: true;
}

export const STONE_BENEFITS = ["darkvision", "speed", "acid", "cold", "fire", "lightning", "poison", "thunder", "mighty-build", "tremorsense"] as const;
export type StoneBenefit = typeof STONE_BENEFITS[number];
export type StonePower = "transformation" | "life" | "panacea" | "youth";
export type WizardStoneAction =
  | { kind: "stone"; benefits: StoneBenefit[] }
  | { kind: "lendStone" | "takeStone" }
  | { kind: "masterStone"; effect: StonePower; self?: true; slot?: PcPoolId };

export type WizardEye = "darkvision" | "comprehension" | "invisibility";

export interface WizardCasting {
  classId: PcClassId;
  createWard?: true;
  restore?: PcPoolId;
  overchannel?: true;
  split?: true;
  empower?: true;
  phantasmal?: true;
  splinter?: true;
  thralls?: true;
  shape?: { beastId: number; keepTemp?: true };
  bead?: true;
  fastRitual?: true;
  fromMind?: true;
  obscure?: string;
  replaceDamage?: { spell: PcSpellId; type: string };
}

/** A decision left open by a cast. A slot refund can only refer to the cast just paid for. */
export interface WizardCast {
  spell: PcSpellId;
  rank: number;
  slot?: { poolId: PcPoolId; spent: number; retained?: true };
  options?: WizardCasting;
  resolved?: "stopped" | "failed";
  backlash?: number;
  triggered?: true;
  /** One opportunity for each matching book held at the time of this cast. */
  volumes?: PcInventoryRowId[];
}

export interface WizardScroll {
  name: string;
  /** The written printing survives losing the prepared page. Older scrolls have neither fact. */
  source?: string;
  timing?: { longCast: boolean; sustained: boolean };
  magic?: Pick<PcSpellFacts, "attack" | "damage">;
  level: number;
  casterLevel: number;
  dc?: number;
  attack?: number;
  count: number;
}

/** All references here are character-local. No hidden catalog links in play JSON. */
export interface WizardState {
  classId: PcClassId;
  /** Additional places used when preparing with one Grimoire Infinitus, outside the ordinary list. */
  grimoire?: { rowId: PcInventoryRowId; spells: PcSpellId[] };
  /** Copies made into specific volumes, separate from their prewritten pages. */
  volumes?: WizardVolume[];
  lastVolume?: { rowId: PcInventoryRowId; result: string };
  backup?: PcSpellId[];
  missing?: PcSpellId[];
  scrolls?: WizardScroll[];
  lastCopy?: { name: string; cost: number; minutes: number; scroll?: "success" | "failure" };
  /** Choices opened by the last completed rest. Each is available at most once. */
  prepare?: "short" | "long";
  cantrip?: true;
  mastery?: true;
  scrivener?: true;
  scroll?: PcSpellId;
  awaken?: true;
  cast?: WizardCast;
  portent?: number[];
  eye?: WizardEye;
  seeInvisible?: true;
  usedThisTurn?: "surge" | "portent";
  illusions?: { spell: PcSpellId; object?: string }[];
  memory?: { spell: PcSpellId; target: string; minutes?: number };
  overchannel?: number;
  singing?: true;
  deflection?: "armor" | "save";
  /** Exact use, so a repeated deflection cannot inherit a prior turn on Undo. */
  deflectionAt?: number;
  deflectionTurn?: true;
  deflectionBuried?: BuriedTurn[];
  concentrating?: true;
  surges?: number;
  future?: number;
  outcome?: "success" | "failure";
  mind?: true;
  bead?: { spell: PcSpellId; rank: number; dc?: number; attack?: number };
  lost?: { spells: PcSpellId[]; rests: number }[];
  density?: "light" | "heavy" | "other";
  horizon?: true;
  form?: WizardForm;
  /** The owner of the pre-combat balance is independent of any later casting. */
  openingFormAt?: number;
  /** Bound only. Keep the exact Beasts here, never in the public event or history. */
  formHistory?: Pick<WizardForm, "beast" | "at">[];
  /** Legacy running boards can retain one former Beast here. */
  previousForm?: Pick<WizardForm, "beast" | "at" | "board">;
  bloodied?: true;
  familiar?: "skeleton" | "zombie" | "undead" | "normal";
  stoneReady?: true;
  lentStone?: StoneBenefit[];
  crumbled?: true;
  transmuted?: { effect: StonePower; years?: number; healed?: number };
  alteration?: "aquatic" | "appearance" | "weapons";
}

export interface WizardPayment {
  /** Materials already paid from party funds, or use the sheet's coins and make change. */
  payment: "purse" | "paid";
  quill?: true;
}

export type WizardBookAction =
  | (WizardPayment & { kind: "copy"; spellId: number; from: "book" | "library" | "scroll" | "volume"; arcana?: number })
  | { kind: "cantrip"; replace: PcSpellId; spellId: number }
  | { kind: "mastery"; replace: PcSpellId; spellId: number };

export type WizardWriting =
  | (WizardPayment & { kind: "backup" | "rebuild"; spells: PcSpellId[] })
  | { kind: "loseBook" | "findBook" | "awakenBook" }
  | (WizardPayment & { kind: "scribe"; spell: PcSpellId })
  | { kind: "useScroll"; index: number }
  | { kind: "scrivener"; spell: PcSpellId }
  | { kind: "useScrivener" }
  | { kind: "prepare"; spells: PcSpellId[]; grimoire?: PcInventoryRowId };

export type WizardRecharge = "teleport" | "splinter" | "illusorySelf";

export type WizardAction = WizardWriting | WizardStoneAction
  | { kind: "resolveWard" }
  | { kind: "fuelWard" | "defense"; slot: PcPoolId }
  | { kind: "projectWard" | "absorb"; amount: number }
  | { kind: "resolveSpell"; stopped: boolean }
  | { kind: "restore"; slot: PcPoolId }
  | { kind: "nextTurn" | "seeInvisible" | "endSight" | "endMemory" }
  | { kind: "solid"; index: number; object: string }
  | { kind: "endIllusion"; index: number }
  | { kind: "memory"; minutes: number }
  | { kind: "recordPortent"; rolls: number[] }
  | { kind: "portent"; index: number }
  | { kind: "eye"; sight: WizardEye }
  | { kind: "sing" | "quiet" | "endDeflection" | "surge" | "endMind" | "releaseBead" | "endGravity" | "endShape" | "endAlteration" }
  | { kind: "deflect"; against: "armor" | "save" }
  | { kind: "concentrate"; active: boolean }
  | { kind: "maintainShape" }
  | { kind: "recharge"; feature: WizardRecharge; slot: PcPoolId }
  | { kind: "mind" | "horizon"; slot?: PcPoolId }
  | { kind: "word"; spells: PcSpellId[]; total: number; rests: number }
  | { kind: "density"; effect: "light" | "heavy" | "other" }
  | { kind: "future"; outcome: "success" | "failure" }
  | { kind: "familiar"; form: NonNullable<WizardState["familiar"]> }
  | { kind: "alter"; form: NonNullable<WizardState["alteration"]> }
  | { kind: "harvest" }
  | { kind: "extinguish"; slot: PcPoolId }
  | { kind: "use"; feature: "teleport" | "hypnotic" | "charm" | "illusorySelf" | "deathsMaster" | "chronalShift" | "stasis" | "attraction" };

export interface WizardVolume {
  rowId: PcInventoryRowId;
  spells: PcSpellId[];
  sealed?: true;
  semblance?: true;
  usedTongue?: true;
  offeredHp?: number;
}

export type WizardVolumeAction =
  | (WizardPayment & { kind: "write"; spells: PcSpellId[] })
  | { kind: "study"; replace: PcSpellId; spell: PcSpellId; studied: true }
  | { kind: "seal" | "unseal" | "semblance" | "endSemblance" }
  | { kind: "acceptHp"; replace: boolean }
  | { kind: "erase"; confirmed: true }
  | { kind: "tome"; spell: PcSpellId }
  | { kind: "transform"; charges: number; object: string; confirmed: true }
  | { kind: "adjust"; bonus: boolean; confirmed: true }
  | { kind: "escape"; confirmed: true }
  | { kind: "enhance"; spell: PcSpellId; self?: true; oneCreature?: true; confirmed: true };

/** Choices are scoped to the current player. Keep a local snapshot without a catalog link during the spell. */
export interface WizardBeastChoice {
  id: number;
  source: string;
  name: string;
  cr: number;
  hp: number;
  ac: number;
  size: string;
  speeds: DnD5eEntityDetails["speeds"];
}

export interface WizardBeast extends Omit<WizardBeastChoice, "id">, Pick<DnD5eEntityDetails,
  "abilityScores" | "skills" | "saves" | "senses" | "actions" | "traits" | "resistances" | "immunities" | "vulnerabilities"
  | "conditionImmunities" | "passivePerception"> {}

export interface WizardForm {
  beast: WizardBeast;
  at: number;
  /** Only a remaining grant from this exact spell disappears when concentration ends. */
  temporary?: true;
  /** Links the casting to its own public Concentration effect. Reset restores the opening HP source. */
  board?: { application?: number; startedWithGrant?: true };
  /** One pending Concentration save per source of damage, in order. */
  saves?: number[];
}

/** Request only. The server checks the exact action against the locked character. */
export type WizardLiveCommand = Extract<PcSheetCommand, { kind: "cast" | "wizard" | "wizardVolume" }>;
