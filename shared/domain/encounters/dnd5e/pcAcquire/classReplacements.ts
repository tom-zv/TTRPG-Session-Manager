import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./marks.js";
import { pcKeepsOwnText } from "./origins.js";

// A subclass's `replacesClassFeatures` names class features its text takes the place of (WoW p. 35). While that subclass
// is held, the class's plan leaves them out, and a copy the class gave earlier goes by the removal rules.

/** Whether the subclass replaces the class feature of this name, book and class level. */
export const pcReplacesClassFeature = (
  subclass: PcCatalogOptionDetail | undefined, feature: { name: string; source: string; level?: number },
): boolean => subclass?.metadata.replacesClassFeatures?.some(entry =>
  entry.name === feature.name && entry.source === feature.source && entry.level === feature.level) ?? false;

/** The class option's feature options the subclass replaces. */
export const pcReplacedReferences = (option: PcCatalogOptionDetail, subclass: PcCatalogOptionDetail): number[] =>
  option.references.flatMap(({ option: target, level }) => pcReplacesClassFeature(subclass, { ...target, level: level ?? target.level }) ? [target.id] : []);

/** The class's features the subclass replaces. A pick's own feature is none of them, nor is one added by hand. */
export const pcReplacedClassFeatures = (build: PcBuild, classId: PcClassId, subclass: PcCatalogOptionDetail | undefined): PcFeature[] =>
  build.features.filter(feature => feature.classId === classId && !feature.from && feature.source.catalogId !== undefined
    && feature.source.applied?.includes(`${PC_AWARD_MARK}class:${classId}`)
    && pcReplacesClassFeature(subclass, { name: feature.source.name, source: feature.source.book ?? "", level: feature.level }));

/** Those of them that go: what the player wrote or changed stays. */
export const pcGoingClassFeatures = (build: PcBuild, classId: PcClassId, subclass: PcCatalogOptionDetail | undefined): PcFeature[] =>
  pcReplacedClassFeatures(build, classId, subclass).filter(feature => !feature.extra && !pcKeepsOwnText(feature));
