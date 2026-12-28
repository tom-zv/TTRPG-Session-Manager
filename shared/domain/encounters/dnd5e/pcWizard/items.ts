import type { PcSheet } from "shared/DTO/pcSheets/types.js";

/** TCE p. 120. Holding it is required for the focus and casting bonus, not for recovery. */
export function arcaneGrimoire(sheet: PcSheet) {
  return sheet.inventory.items.find(row => row.quantity > 0 && row.copy?.attuned && row.rules?.wizardBook === "arcaneGrimoire");
}

export function arcaneRecoveryBudget(sheet: PcSheet, wizardLevel: number) {
  return Math.ceil(wizardLevel / 2) + (arcaneGrimoire(sheet) ? 1 : 0);
}
