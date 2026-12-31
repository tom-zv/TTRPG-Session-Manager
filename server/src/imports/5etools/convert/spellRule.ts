import type { Amount, CastAbility, CastResult, CastStep, CastTargets, Moment, SpellEffect } from "shared/domain/dnd5e/spellCast.js";

// The row of one spell, and the words that rows are written in: spellRules.ts for the revised book, otherSpellRules.ts for the rest.

/**
 * Everything special about one spell: the effect it leaves, written out from its rules text, and the steps the
 * derivation reads wrong. Dice, saves and slot rules that a step already says stay out of the reminders.
 */
export interface SpellRule {
  effect?: Omit<SpellEffect, "variants" | "bySlot">;
  /** The key of each comes from its name. */
  variants?: { name: string; rules: NonNullable<SpellEffect["variants"]>[number]["rules"] }[];
  bySlot?: SpellEffect["bySlot"];
  steps?: Correction;
  /** For whoever fills in the cast: which target, roll or amount, where no step can say it. What matters afterwards is a reminder. */
  note?: string;
}

export interface Correction {
  page: number;
  /** What the import derives from the pinned record. Anything else means that the text or the reading changed, and stays. */
  from: CastStep[];
  to: CastStep[];
}

type Creatures = Extract<CastTargets, { who: "creatures" }>;

export const creatures = (count: number | null, perLevel?: number): Creatures =>
  ({ who: "creatures", count: count === null ? null : { base: count, ...(perLevel ? { perLevel } : {}) } });
export const only = (targets: Creatures, ...creatureTypes: string[]): Creatures => ({ ...targets, creatureTypes });
export const humanoids = (count: number | null) => only(creatures(count), "humanoid");
export const OUTSIDERS = ["celestial", "elemental", "fey", "fiend", "undead"];
export const area = creatures(null);
export const dice = (base: number, sides: number, perLevel?: number): Amount => ({ dice: { base, sides, ...(perLevel ? { perLevel } : {}) } });
export const always = (targets: CastTargets, ...results: CastResult[]): CastStep => ({ targets, test: null, results });
export const save = (targets: CastTargets, ability: CastAbility, ...results: CastResult[]): CastStep => ({ targets, test: { kind: "save", ability }, results });
export const attack = (reach: "melee" | "ranged", ...results: CastResult[]): CastStep => ({ targets: creatures(1), test: { kind: "attack", reach }, results });
export const damage = (on: CastResult["on"], amount: Amount, ...damageTypes: string[]): CastResult => ({ on, kind: "damage", damageTypes, amount });
export const halved = (amount: Amount, ...damageTypes: string[]): CastResult => ({ on: "landed", kind: "damage", damageTypes, amount, half: true });
export const effect = (on: CastResult["on"], variant?: string): CastResult => ({ on, kind: "effect", ...(variant ? { variant } : {}) });
export const on = (when: Moment[], step: CastStep): CastStep => ({ when, ...step });
export const heal = (amount: Extract<CastResult, { kind: "heal" | "tempHp" }>["amount"]): CastResult => ({ on: "always", kind: "heal", amount });
export const tempHp = (amount: Extract<CastResult, { kind: "heal" | "tempHp" }>["amount"]): CastResult => ({ on: "always", kind: "tempHp", amount });
export const self: CastTargets = { who: "self" };
/** The caster keeps the spell going. */
export const held = always(self, effect("always"));
export const affected: CastTargets = { who: "affected" };
/** A later save that ends it. */
export const released: CastResult = { on: "resisted", kind: "end" };

/** What the table does once a spell of these kinds has ended. */
export const SUMMON_GONE = "The summoned creature disappears. Take it off the board.";
export const RETURNS = "It returns to the space it left, or to the nearest free one.";

export const SKILLS = ["Acrobatics", "Animal Handling", "Arcana", "Athletics", "Deception", "History", "Insight", "Intimidation", "Investigation",
  "Medicine", "Nature", "Perception", "Performance", "Persuasion", "Religion", "Sleight of Hand", "Stealth", "Survival"];
