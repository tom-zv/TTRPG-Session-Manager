import type { PcSpell } from "shared/DTO/pcSheets/types.js";

export function concentrationDc(damage: number) {
  return Math.min(30, Math.max(10, Math.floor(damage / 2)));
}

export function needsPricedOrConsumedMaterial(spell: PcSpell) {
  return !!spell.details?.materialCost
    || /\b(consum\w+|\d[\d,.]*\+?\s*(?:cp|sp|ep|gp|pp))\b/i.test(spell.details?.components ?? "");
}
