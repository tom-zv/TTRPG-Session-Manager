import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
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
