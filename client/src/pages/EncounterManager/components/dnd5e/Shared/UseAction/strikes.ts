import type { UseMember, UseStrike } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { rollDie, type Die } from "../dice.js";
import { parseAmount } from "../amount.js";

export type StrikeDraft = Pick<UseStrike, "instanceId" | "grade" | "agonizing" | "bladeWard"> & { attackTotal?: string; rolledAttack?: string; damage?: string; hex?: string; canceled?: AttackModifier };

export function openStrike({ instanceId, grade, attackTotal, damage, hex, agonizing, bladeWard }: UseStrike): StrikeDraft {
  return { instanceId, grade, agonizing, bladeWard, attackTotal: String(attackTotal ?? ""), damage: String(damage ?? ""), hex: String(hex ?? "") };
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

export function attackRoll(bonus: number, modifier?: AttackModifier, bladeWard?: number, die: Die = rollDie) {
  const first = die(20);
  const keep = modifier === "advantage" ? Math.max : Math.min;
  const natural = modifier ? keep(first, die(20)) : first;
  const penalty = bladeWard === undefined ? 0 : die(4);
  return {
    attackTotal: String(natural + bonus - penalty),
    rolledAttack: `d20: ${natural}` + (penalty ? ` · Blade Ward −${penalty}` : ""),
  };
}

export function attackFormula(bonus: number, modifier?: AttackModifier, bladeWard?: number) {
  const dice = modifier === "advantage" ? "Higher of 2d20" : modifier === "disadvantage" ? "Lower of 2d20" : "1d20";
  return dice + (bonus >= 0 ? "+" : "") + bonus + (bladeWard === undefined ? "" : " − 1d4");
}

export function attackNote({ attackTotal, bladeWard }: Pick<StrikeDraft, "attackTotal" | "bladeWard">) {
  const total = signedTotal(attackTotal ?? "");
  return { ...(total !== null && { attackTotal: total }), ...(bladeWard !== undefined && { bladeWard }) };
}

/** A Hex die counts only on a hit against a target that still has the curse. */
export function hexNote({ grade, hex }: Pick<StrikeDraft, "grade" | "hex">, hexed = true) {
  const total = hexed && (grade === "hit" || grade === "critical") ? parseAmount(hex ?? "", true) : null;
  return total === null ? undefined : { hex: total };
}

/** The one attack beside a save, kept while the creature it names is a target. Any other choice starts it anew. */
export const attackOn = (rows: StrikeDraft[] | undefined, targets: readonly UseMember[]): [StrikeDraft] => {
  const own = rows?.[0];
  return [own && targets.some(target => target.instanceId === own.instanceId) ? own : {}];
};

/** Without `hexed` a typed Hex die is kept as it is, for a review that will be opened again. */
export function strikeRolls(rows: StrikeDraft[], targets: readonly UseMember[], hexed?: ReadonlySet<number>): UseStrike[] {
  return rows.map(({ instanceId, grade, attackTotal, damage, hex, agonizing, bladeWard }) => {
    const amount = grade === "hit" || grade === "critical" ? parseAmount(damage ?? "", true) : null;
    return {
      ...(targets.some(t => t.instanceId === instanceId) && { instanceId }),
      ...(agonizing !== undefined && grade && grade !== "miss" && { agonizing }),
      ...(grade && { grade }), ...attackNote({ attackTotal, bladeWard }), ...(amount !== null && { damage: amount }),
      ...hexNote({ grade, hex }, !hexed || instanceId !== undefined && hexed.has(instanceId)),
    };
  });
}
