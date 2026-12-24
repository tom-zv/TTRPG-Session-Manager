import type { PcChangePlan, PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcCastsSpells } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcHeldFeatSpellSlot, pcHidesSlotFeat } from "shared/domain/encounters/dnd5e/pcFeatSpellSlot.js";

export const UNSHOWN_SPELLS = "Spells given by another feature the GM has not shown";

/**
 * The save takes a feat's table spells with the last Spellcasting or Pact Magic. A viewer who cannot read the feat holds
 * no marks that say which spells those are, so the plan checks them on save, naming neither them nor the feat (C15-2-R2).
 */
export function pcWithHiddenTableRows<T extends PcChangePlan & { pending: PcChangeRemoval[] }>(before: PcBuild, plan: T, after: PcBuild): T {
  if (!pcCastsSpells(before) || pcCastsSpells(after)) return plan;
  const held = after.features.some(({ id, source }) => {
    if (source.catalogId !== undefined || !pcHidesSlotFeat(source)) return false;
    const paid = new Set((source.applied ?? []).flatMap(mark => pcHeldFeatSpellSlot(mark, source)?.local?.spellIds ?? []));
    return after.spellSources.some(list => list.featureId === id && list.spells.some(spell => paid.has(spell.id)));
  });
  return held ? { ...plan, pending: [...plan.pending, { what: "spell", label: UNSHOWN_SPELLS }] } : plan;
}
