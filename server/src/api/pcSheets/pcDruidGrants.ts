import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";

/** XGE's level 14 feature keeps its original parent. The revised circle, including a borrowed one, lists that exact row. */
export function druidWalkerGrant(
  caster: PcClass, subclass: PcCatalogOptionDetail | null | undefined, option: PcCatalogOptionDetail, level?: number,
): boolean {
  return caster.origin.name === "Druid" && (caster.origin.book === "XPHB" || caster.origin.book === "WoW")
    && caster.level >= 14 && (level === undefined || level >= 14)
    && !!subclass && subclass.id === caster.subclass?.catalogId && subclass.kind === "subclass" && subclass.origin === "imported"
    && subclass.parent?.name === "Druid" && subclass.parent.source === "XPHB"
    && subclass.name === "Circle of Dreams" && subclass.source === "XGE"
    && option.kind === "subclassFeature" && option.origin === "imported" && option.source === "XGE"
    && option.name === "Walker in Dreams" && option.level === 14
    && option.parent?.name === subclass.name && option.parent.source === subclass.source
    && subclass.references.some(ref => ref.relation === "progression" && ref.level === 14 && ref.option.id === option.id);
}
