import type { UseMember, UseStrike } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { parseAmount } from "../amount.js";

export type StrikeDraft = Pick<UseStrike, "instanceId" | "grade"> & { attackTotal?: string; damage?: string };

export function openStrike({ instanceId, grade, attackTotal, damage }: UseStrike): StrikeDraft {
  return { instanceId, grade, attackTotal: String(attackTotal ?? ""), damage: String(damage ?? "") };
}

export function signedTotal(text: string) {
  return /^[+-]?\d+$/.test(text.trim()) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
}

export function strikeRolls(rows: StrikeDraft[], targets: readonly UseMember[]): UseStrike[] {
  return rows.map(({ instanceId, grade, attackTotal, damage }) => {
    const total = signedTotal(attackTotal ?? "");
    const amount = grade === "hit" || grade === "critical" ? parseAmount(damage ?? "", true) : null;
    return {
      ...(targets.some(t => t.instanceId === instanceId) && { instanceId }),
      ...(grade && { grade }), ...(total !== null && { attackTotal: total }), ...(amount !== null && { damage: amount }),
    };
  });
}
