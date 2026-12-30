import type { UseMember, UseStrike } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { rollDie, type Die } from "../dice.js";
import { parseAmount } from "../amount.js";

export type StrikeDraft = Pick<UseStrike, "instanceId" | "grade" | "agonizing"> & { attackTotal?: string; damage?: string; canceled?: AttackModifier };

export function openStrike({ instanceId, grade, attackTotal, damage, agonizing }: UseStrike): StrikeDraft {
  return { instanceId, grade, agonizing, attackTotal: String(attackTotal ?? ""), damage: String(damage ?? "") };
}

export function signedTotal(text: string) {
  return /^[+-]?\d+$/.test(text.trim()) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
}

export type AttackModifier = "advantage" | "disadvantage";

/** A single roll spends both effects even when their dice cancel. Other sources are table facts. */
export function attackDice(guided: boolean, mocked: boolean, canceled?: AttackModifier) {
  const modifier = guided === mocked ? undefined : guided ? "advantage" : "disadvantage";
  return { guided, mocked, modifier, rolling: modifier === canceled ? undefined : modifier } as const;
}

export function attackRoll(bonus: number, modifier?: AttackModifier, die: Die = rollDie) {
  const first = die(20);
  if (!modifier) return first + bonus;
  const keep = modifier === "advantage" ? Math.max : Math.min;
  return keep(first, die(20)) + bonus;
}

export function attackFormula(bonus: number, modifier?: AttackModifier) {
  const dice = modifier === "advantage" ? "Higher of 2d20" : modifier === "disadvantage" ? "Lower of 2d20" : "1d20";
  return dice + (bonus >= 0 ? "+" : "") + bonus;
}

export function strikeRolls(rows: StrikeDraft[], targets: readonly UseMember[]): UseStrike[] {
  return rows.map(({ instanceId, grade, attackTotal, damage, agonizing }) => {
    const total = signedTotal(attackTotal ?? "");
    const amount = grade === "hit" || grade === "critical" ? parseAmount(damage ?? "", true) : null;
    return {
      ...(targets.some(t => t.instanceId === instanceId) && { instanceId }),
      ...(agonizing !== undefined && grade && grade !== "miss" && { agonizing }),
      ...(grade && { grade }), ...(total !== null && { attackTotal: total }), ...(amount !== null && { damage: amount }),
    };
  });
}
