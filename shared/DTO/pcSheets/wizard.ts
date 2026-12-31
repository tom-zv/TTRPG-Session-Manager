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
  | { kind: "masterStone"; effect: StonePower; slot?: PcPoolId };

export interface WizardCasting {
  classId: PcClassId;
  createWard?: true;
  restore?: PcPoolId;
  overchannel?: true;
  split?: true;
  empower?: true;
  splinter?: true;
  thralls?: true;
  shape?: { beastId: number; keepTemp?: true };
  bead?: true;
  fastRitual?: true;
  fromMind?: true;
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
  backup?: PcSpellId[];
  missing?: PcSpellId[];
  scrolls?: WizardScroll[];
  /** Choices opened by the last completed rest. Each is available at most once. */
  prepare?: "short" | "long";
  cantrip?: true;
  mastery?: true;
  scrivener?: true;
  scroll?: PcSpellId;
  awaken?: true;
  portent?: number[];
  /** Uses since the last Long Rest. The second and later ones hurt. */
  overchannel?: number;
  surges?: number;
  future?: number;
  lost?: { spells: PcSpellId[]; rests: number }[];
  form?: WizardForm;
  stoneReady?: true;
  lentStone?: StoneBenefit[];
  crumbled?: true;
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
  | { kind: "resolveWard" | "future" | "endShape" }
  | { kind: "fuelWard" | "restore"; slot: PcPoolId }
  | { kind: "recordPortent"; rolls: number[] }
  | { kind: "portent"; index: number }
  | { kind: "surges"; count: number }
  | { kind: "recharge"; feature: WizardRecharge; slot: PcPoolId }
  | { kind: "word"; spells: PcSpellId[]; total: number; rests: number };

export interface WizardVolume {
  rowId: PcInventoryRowId;
  spells: PcSpellId[];
  sealed?: true;
  usedTongue?: true;
}

export type WizardVolumeAction =
  | (WizardPayment & { kind: "write"; spells: PcSpellId[] })
  | { kind: "study"; replace: PcSpellId; spell: PcSpellId; studied: true }
  | { kind: "seal" | "unseal" }
  | { kind: "erase"; confirmed: true }
  | { kind: "tome"; spell: PcSpellId };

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
  /** Left. The body is kept until a rest so that Undo can bring it back. */
  ended?: true;
}

/** Request only. The server checks the exact action against the locked character. */
export type WizardLiveCommand = Extract<PcSheetCommand, { kind: "cast" | "wizard" }>;
