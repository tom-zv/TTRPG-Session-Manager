import type { UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { parseAmount } from "../amount.js";

/** The typed share of each chosen target. One still empty is left out, never sent as zero. */
export function healAmounts(typed: Record<number, string> | undefined, targets: readonly Pick<UseMember, "instanceId">[]) {
  const amounts = targets.flatMap(({ instanceId }) => {
    const amount = parseAmount(typed?.[instanceId] ?? "", true);
    return amount === null ? [] : [{ instanceId, amount }];
  });
  return amounts.length ? { amounts } : {};
}
