import type { Amount, CastStep, Growing, SpellCast } from "../../../dnd5e/spellCast.js";

/** What the numbers of a cast grow with. */
export interface CastScale {
  /** The spell's own level. Zero for a cantrip. */
  level: number;
  castLevel: number;
  characterLevel: number;
  /** The caster's spellcasting ability modifier. */
  modifier: number;
}

export interface Dice {
  /** "10d6+3" */
  text: string;
  count: number;
  sides: number;
  /** A bigger die that the spell's note allows. */
  orSides?: number;
  flat: number;
  min: number;
  max: number;
}

/** A slot adds for every level above the spell's own. A cantrip adds at character levels 5, 11 and 17. */
export function grown({ base, perLevel = 0 }: Growing, { level, castLevel, characterLevel }: CastScale): number {
  const steps = level === 0 ? [5, 11, 17].filter(at => characterLevel >= at).length : Math.max(0, castLevel - level);
  return base + perLevel * steps;
}

/** What to roll. A critical hit doubles the dice and nothing else. */
export function diceOf({ dice, flat, modifier }: Amount, scale: CastScale, critical = false): Dice {
  const count = dice ? grown(dice, scale) * (critical ? 2 : 1) : 0;
  const { sides = 0, orSides } = dice ?? {};
  const added = (flat ? grown(flat, scale) : 0) + (modifier ? scale.modifier : 0);
  const sign = added > 0 ? "+" : "−";
  return {
    text: count ? [sides, orSides].filter(Boolean).map(die => `${count}d${die}${added ? sign + Math.abs(added) : ""}`).join(" or ") : String(added),
    count, sides, ...(orSides && { orSides }), flat: added, min: Math.max(0, count + added), max: Math.max(0, count * (orSides ?? sides) + added),
  };
}

/** How many targets a step allows with this slot. Null when nothing limits them. */
export const targetLimit = ({ targets }: CastStep, scale: CastScale) =>
  targets.who === "self" ? 1 : targets.who === "creatures" && targets.count ? grown(targets.count, scale) : null;

/** The step number that the defenses of added results are listed under. */
export const addedStep = (cast: SpellCast) => cast.steps.length;
