import type { PcLentSpell, PcPoolId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { PcCastTerms } from "shared/DTO/pcCatalog/types.js";
import type { Spell } from "../../dnd5e/spell.js";

/** Where a lent spell stands while its cast is planned. */
export const LENT = { sourceId: "lent" as PcSpellSourceId, spellId: "lent" as PcSpellId };

/** A spell with what an ordinary cast asks of it. Its facts are kept under the conditions of a copy on the sheet. */
export function lend(classId: PcLentSpell["classId"], { id, name, source, level, castingTime, castingUnit, concentration, range, duration, material, materialCostCp, materialConsumed, origin, school, damageTypes = [], saves = [], attack }: Spell,
  castTerms: PcCastTerms = {}, poolId?: PcPoolId): PcLentSpell {
  const needed = castTerms.noMaterials ? undefined : [materialCostCp && `worth ${materialCostCp / 100} GP`, materialConsumed && "consumed"].filter(Boolean).join(", ");
  return { classId, spell: { id: LENT.spellId, spellId: id, name, source, level, availability: "alwaysPrepared", castTerms, withSlot: false, ...(poolId ? { freeUsePoolId: poolId } : { atWill: true }),
    ...(origin === "imported" && { magic: { school, castingUnit, damage: damageTypes, ...(attack && { attack: true }), ...(saves.length && { save: true }) } }),
    details: { castingTime, range, duration, components: !castTerms.noMaterials && material ? `M (${material})` : "", paragraphs: [], ...(concentration && { concentration: true }), ...(needed && { materialCost: needed }) } } };
}

/** The sheet as its class has the lent spell, on a source like its own. */
export function withLentSpell(sheet: PcSheet): PcSheet {
  const { build, lent } = sheet, entry = lent && build.classes.find(({ id }) => id === lent.classId);
  if (!entry) return sheet;
  const own = build.spellSources.find(row => row.classId === entry.id && row.featureId === undefined) ?? { classId: entry.id, origin: entry.origin };
  return { ...sheet, build: { ...build, spellSources: [...build.spellSources, { ...own, id: LENT.sourceId, spells: [lent.spell] }] } };
}
