import type { UseAbility } from "shared/domain/dnd5e/useRules.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { isIncapacitatingCondition } from "shared/domain/encounters/dnd5e/pcConditions.js";
import type { UseOutcome } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ChangeDice } from "shared/domain/dnd5e/statChange.js";
import { rollDie, rollExtra, type Die } from "../dice.js";

type Keep = "higher" | "lower";
export interface D20 { bonus: number; keep?: Keep; dice?: readonly ChangeDice[] }

export const signed = (value: number) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;

/**
 * What the GM should know before marking a save. `dice` is there when the stat block says enough to roll it here, `outcome`
 * when nothing is rolled.
 * Magic Resistance counts by itself against a spell alone: whether anything else is magical is the GM's to say.
 */
export function savingThrow(member: DnD5eEntity, ability: UseAbility, spell: boolean): { detail: string; dice?: D20; outcome?: UseOutcome } {
  const has = (names: RegExp) => member.conditions?.some(row => names.test(row.name.trim()));
  if ((ability === "str" || ability === "dex") && has(/^(paralyzed|petrified|stunned|unconscious)$/i)) return { detail: "Fails automatically", outcome: "landed" };
  const restrained = ability === "dex" && has(/^restrained$/i);
  const resists = !!member.traits?.some(trait => /^magic resistance$/i.test(trait.name.trim())), resistant = resists && spell;
  const keep = restrained === resistant ? undefined : resistant ? "higher" : "lower";
  const known = restrained && resistant ? "Restrained and Magic Resistance cancel" : restrained ? "Restrained · Disadvantage" : resistant ? "Magic Resistance · Advantage" : undefined;
  const rule = [known, resists && !spell && "Magic Resistance if this is magical"].filter(Boolean).join(" · ");
  if (member.role === "pc") return { detail: ["Player rolls", rule].filter(Boolean).join(" · ") };
  const listed = member.saves?.[ability]?.trim();
  const base = listed ? Number(listed.replace("−", "-")) : listed === undefined ? scoreModifier(member.abilityScores?.[ability]) : NaN;
  if (!Number.isSafeInteger(base)) return { detail: ["Check the save bonus", rule].filter(Boolean).join(" · ") };
  const bonus = base - (member.exhaustion ?? 0) * 2;
  return { dice: { bonus, keep }, detail: [`Save ${signed(bonus)}`, rule].filter(Boolean).join(" · ") };
}

const EVASION = /^evasion$/i;
/** What Evasion makes of a Dexterity save for half damage. `features`: those of a character, whose stat block has none. */
export const evasionText = ({ traits = [], conditions }: Pick<DnD5eEntity, "traits" | "conditions">, features: readonly { name: string }[] = []) =>
  [...traits, ...features].some(({ name }) => EVASION.test(name.trim())) && !conditions?.some(isIncapacitatingCondition)
    ? "Evasion · no damage on a success, half on a failure" : undefined;

/** How a rolled save went. Without a DC nobody knows yet. */
export const saveOutcome = (total: number, dc: number | undefined) => dc === undefined ? undefined : total >= dc ? "resisted" : "landed";

export function rollD20({ bonus, keep, dice = [] }: D20, die: Die = rollDie) {
  const first = die(20), second = keep && die(20);
  const natural = second ? (keep === "lower" ? Math.min : Math.max)(first, second) : first;
  const more = rollExtra(dice, die), total = natural + bonus + more.total;
  return { natural, total, text: `${second ? `${first}, ${second} → ` : ""}${natural} ${signed(bonus)}${more.text} = ${total}` };
}
