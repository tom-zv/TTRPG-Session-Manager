import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import type { PcBuild, PcClass, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcSubclassLenders, pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import type { readRangerPrintings } from "./pcSheetModel.js";

type Printings = Awaited<ReturnType<typeof readRangerPrintings>>;

/** TCE's feature is shared by two progressions. Its original parent is absent in the default import.
 * Check the visible progression and the held class's actual lenders, including a now-hidden class. */
export function mistyWandererGrant(
  printed: Printings, caster: PcClass, klass: PcCatalogOptionDetail | null, subclass: PcCatalogOptionDetail | null,
  feature: PcCatalogOptionDetail, level?: number,
): boolean {
  // Moving a feature in the class table edits just its link. The plan separately gates the spell suggestion.
  const reached = Math.min(caster.level, level ?? caster.level);
  if (!klass || klass.kind !== "class" || caster.origin.catalogId !== klass.id
    || !subclass || subclass.kind !== "subclass" || caster.subclass?.catalogId !== subclass.id || !subclass.parent
    || !pcTakesSubclass(klass.id, pcSubclassLenders(klass.references), subclass.parent.id)
    || !subclass.references.some(ref =>
      ref.relation === "progression" && ref.option.id === feature.id && ref.level !== undefined && ref.level <= reached)) return false;

  // A native feature follows its own subclass when the GM changes the class it belongs to.
  if (feature.id === printed.revisedMisty) return feature.parent?.id === subclass.id;
  if (feature.id !== printed.misty || feature.parent?.id !== printed.original) return false;
  return subclass.id === printed.original && subclass.parent.id === printed.legacy
    || subclass.id === printed.inherited && subclass.parent.id === printed.ranger;
}

/** Follow the owner's saved local copies. XPHB separates the slot and free casts of Summon Fey.
 * An earlier ordinary preparation on that same list, or another caster's copy, keeps its own terms. */
export function feySpellOwners(build: PcBuild, spells: PcSpellView[], printed: Printings) {
  for (const entry of build.classes) {
    const sub = entry.subclass?.catalogId;
    if (!entry.origin.catalogId || !sub || entry.level < 11
      || (sub !== printed.original && sub !== printed.inherited && sub !== printed.revised)) continue;

    const marks = pcSpellMarks(entry.subclass).filter(mark => mark.classLevel && !mark.choice && !mark.branch);
    // A hidden printing loses its catalog link on the view. Match the saved source and local
    // copy before redaction, and carry only the casting guidance onto the visible row.
    const sources = build.spellSources.filter(row => row.classId === entry.id && !row.featureId);
    const owns = (spell: PcSpellView, ...ids: (number | undefined)[]) => sources.some(source =>
      source.id === spell.sourceId && source.spells.some(copy => copy.id === spell.id && copy.spellId !== undefined
        && ids.includes(copy.spellId) && (spell.spellId === undefined || copy.spellId === spell.spellId)));
    const summon = spells.filter(spell => spell.level === 3 && owns(spell, sub === printed.original ? printed.olderSummon : printed.summon));
    const earned = (spell: PcSpellView, level: number) => marks.some(mark => mark.level === level && mark.id === spell.id);
    if (summon.some(spell => earned(spell, 11))) {
      for (const spell of summon) {
        if (earned(spell, 11) || (sub === printed.revised && earned(spell, 9))) spell.rangerGrant = "reinforcements";
      }
    }
    const feature = sub === printed.revised ? printed.revisedMisty : printed.misty;
    const steps = build.features.filter(row => feature && row.classId === entry.id && row.source.catalogId === feature)
      .flatMap(row => pcSpellMarks(row.source)).filter(mark => mark.classLevel && mark.level <= entry.level && !mark.choice && !mark.branch);
    if (!steps.length) continue;
    for (const spell of spells) {
      if (spell.level === 2 && owns(spell, printed.step, printed.olderStep)
        && (earned(spell, 5) || steps.some(mark => mark.id === spell.id))) spell.rangerGrant = "wanderer";
    }
  }
}
