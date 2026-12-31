import type { ArtificerCast } from "./artificer.js";
import type {
  PcCastingPayment, PcClassId, PcFeatureChoiceSelection, PcFeatureId, PcSpell, PcSpellId, PcSpellSourceId,
} from "./types.js";

/** Table declarations. These never grant app privileges or authorize edits to another character. */
export type PaladinOathDecision =
  | { kind: "earlyHero"; approved: true }
  | { kind: "fall"; approved: true }
  | { kind: "correct"; mistaken: true }
  | { kind: "atone"; approved: true; demonstrated: true; deity: string; replacement: number }
  | { kind: "cancelTrial"; approved: true; mistaken: true }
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

export interface PaladinCast {
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  payment: PcCastingPayment;
  /** A cross-class cast uses the focus chosen against this inventory. */
  artificer?: ArtificerCast & { revision: number };
}

export const STEED_TYPES = ["Celestial", "Fey", "Fiend", "Undead"] as const;
export type SteedType = typeof STEED_TYPES[number];
export interface PaladinSteed {
  form: string;
  type: SteedType;
  rank: number;
  hp: number;
  /** Its bonus action, back on a Long Rest. */
  used: boolean;
  diceSpent: number;
}

/** A catalog ID is a request. The server supplies the spell, ability, mastery labels and grant marks. */
export type PaladinChoice =
  | { kind: "prepare"; outgoing: PcSpellId; spellId: number }
  | { kind: "blessed"; outgoing: PcSpellId; spellId: number }
  | { kind: "arcane"; outgoing: PcSpellId; spellId: number }
  | { kind: "mastery"; weapons: string[] };

export const EBON_RUNES = ["Blood", "Frost", "Unholy"] as const;
export type EbonRune = typeof EBON_RUNES[number];
export interface RuneWeapon {
  rune: EbonRune;
  weapon: string;
}
export interface Runeforging {
  inscribed?: RuneWeapon;
  transfer?: boolean;
  replaceAt?: number;
  history?: { level: number; was: RuneWeapon }[];
}

export interface PaladinState {
  owner: PcClassId;
  forging?: Runeforging;
  steed?: PaladinSteed;
  element?: PaladinElement;
  rest?: { level: number; prepare: boolean; mastery: boolean };
  styleLevels?: Partial<Record<"blessed" | "arcane", number>>;
  /** Server only. Undo of the level can restore a prior spell even if its catalog link is now hidden. */
  styleUndo?: { rule: "blessed" | "arcane"; level: number; featureId: PcFeatureId; replacement: number; spell: PcSpell; pick: PcFeatureChoiceSelection; mark: string }[];
}

export type PaladinAction =
  | PaladinChoice
  | { kind: "inscribe"; rune: EbonRune; weapon: string }
  | { kind: "element"; element: PaladinElement }
  | { kind: "summon"; cast: PaladinCast; form: string; type: SteedType }
  | { kind: "steedHp"; amount: number; change: "damage" | "heal" | "die" }
  | { kind: "steedCounter"; counter: "hitDie" | "ability"; change: "spend" | "restore" }
  | { kind: "riderDied" };
