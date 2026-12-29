import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import type { PcBuild, PcClass, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcSubclassLenders, pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import type { readRangerPrintings } from "./pcSheetModel.js";

type Printings = Awaited<ReturnType<typeof readRangerPrintings>>;

/** TCE's feature is shared by two progressions. Its original parent is absent in the default import.
 * Resolve the selected progression and the loan from visible records, even when there is no parent to compare. */
export function mistyWandererGrant(
  printed: Printings, caster: PcClass, klass: PcCatalogOptionDetail | null, subclass: PcCatalogOptionDetail | null,
  feature: PcCatalogOptionDetail, level?: number,
): boolean {
  if (!klass || klass.kind !== "class" || caster.origin.catalogId !== klass.id || caster.level < 15 || (level ?? caster.level) < 15
    || !subclass || subclass.kind !== "subclass" || caster.subclass?.catalogId !== subclass.id || !subclass.parent
    || !pcTakesSubclass(klass.id, pcSubclassLenders(klass.references), subclass.parent.id)
    || feature.level !== 15 || !subclass.references.some(ref =>
      ref.relation === "progression" && ref.level === 15 && ref.option.id === feature.id)) return false;

  const legacy = klass.id === printed.legacy;
  if (!legacy && klass.id !== printed.ranger && klass.id !== printed.hunter) return false;
  if (subclass.parent.id !== (legacy ? printed.legacy : printed.ranger)) return false;
  if (feature.id === printed.revisedMisty) {
    return !legacy && subclass.id === printed.revised && feature.parent?.id === subclass.id;
  }
  return feature.id === printed.misty && feature.parent?.id === printed.original
    && subclass.id === (legacy ? printed.original : printed.inherited);
}

/** Follow the owner's saved local copies. XPHB separates the slot and free casts of Summon Fey.
 * An earlier ordinary preparation on that same list, or another caster's copy, keeps its own terms. */
export function feySpellOwners(build: PcBuild, spells: PcSpellView[], printed: Printings) {
  for (const entry of build.classes) {
    const id = entry.origin.catalogId;
    const sub = entry.subclass?.catalogId;
    if (!id || !sub || entry.level < 11) continue;
    const legacy = id === printed.legacy;
    if (!legacy && id !== printed.ranger && id !== printed.hunter) continue;
    if (legacy ? sub !== printed.original : sub !== printed.inherited && sub !== printed.revised) continue;

    const marks = pcSpellMarks(entry.subclass).filter(mark => mark.classLevel && !mark.choice && !mark.branch);
    const sources = build.spellSources.filter(row => row.classId === entry.id && !row.featureId);
    const own = spells.filter(spell => sources.some(source => source.id === spell.sourceId) && spell.spellId !== undefined);
    const summon = own.filter(spell => spell.spellId === (legacy ? printed.olderSummon : printed.summon) && spell.level === 3);
    const earned = (spell: PcSpellView, level: number) => marks.some(mark => mark.level === level && mark.id === spell.id);
    if (summon.some(spell => earned(spell, 11))) {
      for (const spell of summon) {
        if (earned(spell, 11) || (sub === printed.revised && earned(spell, 9))) spell.rangerGrant = "reinforcements";
      }
    }
    if (entry.level < 15) continue;
    const feature = sub === printed.revised ? printed.revisedMisty : printed.misty;
    const steps = build.features.filter(row => feature && row.classId === entry.id && row.source.catalogId === feature)
      .flatMap(row => pcSpellMarks(row.source)).filter(mark => mark.classLevel && mark.level === 15 && !mark.choice && !mark.branch);
    if (!steps.length) continue;
    for (const spell of own) {
      if (spell.level === 2 && (spell.spellId === printed.step || spell.spellId === printed.olderStep)
        && (earned(spell, 5) || steps.some(mark => mark.id === spell.id))) spell.rangerGrant = "wanderer";
    }
  }
}
