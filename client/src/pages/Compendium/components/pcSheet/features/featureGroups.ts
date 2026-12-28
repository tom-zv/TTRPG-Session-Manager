import type { PcBuild, PcFeatureCatalogEntry, PcFeature, PcFeatureId, PcSheet, PcSpecialFeatureFamily } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcFeatureAwardLevel } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { acquiredFeatures } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";

export type FeatureView = "source" | "level";
export type FeatureSort = "name" | "level";

export type FeatureEntry = {
  feature: PcFeature;
  inactiveDiscipline?: true;
  parentId?: PcFeatureId;
  family?: PcSpecialFeatureFamily;
  reference: boolean;
  timelineLevel?: number;
};

const SOURCES: { label: string; family?: PcSpecialFeatureFamily; categories?: PcFeature["category"][] }[] = [
  { label: "Class & subclass", categories: ["class", "subclass"] },
  { label: "Combat maneuvers", family: "maneuver" },
  { label: "Eldritch Invocations", family: "invocation" },
  { label: "Metamagic", family: "metamagic" },
  { label: "Feats", categories: ["feat"] },
  { label: "Species", categories: ["species"] },
  { label: "Background", categories: ["background"] },
  { label: "Items", categories: ["item"] },
  { label: "Custom", categories: ["other"] },
];

const normalizedName = (name: string) => name.trim().toLowerCase();

/** Progression markers from the class tables ("Wizard Subclass", "Subclass Feature"); they have no effect of their own. */
export const isProgressionMarker = (name: string): boolean => / subclass$|^subclass feature$/.test(normalizedName(name));

export function featureSourceName(feature: PcFeature): string | undefined {
  return normalizedName(feature.name) === normalizedName(feature.source.name) ? undefined : feature.source.name;
}

const isClassFeature = (feature: PcFeature) => feature.category === "class" || feature.category === "subclass";

function isBuildReference(feature: PcFeature, build: PcBuild): boolean {
  if (feature.category === "background") return true;
  if (feature.timing || feature.actionLabel || feature.poolIds?.length) return false;
  const name = normalizedName(feature.name);
  // A marker row stands for no feature of its own; with the hidden features it is out of the reading and still in reach.
  if (isClassFeature(feature) && feature.choices.length === 0 && isProgressionMarker(name)) return true;
  if (feature.category === "class") return build.classes.some(entry => name === normalizedName(entry.origin.name));
  if (feature.category === "subclass") return build.classes.some(entry => entry.subclass && name === normalizedName(entry.subclass.name));
  return feature.category === "species" && name === normalizedName(build.species?.name ?? "")
    && !feature.paragraphs.some(text => text.trim()) && feature.choices.length === 0;
}

const isStartingOrigin = (feature: PcFeature) => feature.category === "background" || feature.category === "species";

function isStartingClass(feature: PcFeature, build: PcBuild): boolean {
  const starting = build.classes.find(entry => entry.id === build.startingClassId);
  return feature.category === "class" && starting !== undefined && (
    feature.source.catalogId !== undefined && feature.source.catalogId === starting.origin.catalogId
    || normalizedName(feature.source.name) === normalizedName(starting.origin.name)
  );
}

function characterClassLevel(feature: PcFeature, build: PcBuild, level?: number): number | undefined {
  if (level === undefined) return undefined;
  if (build.classes.length === 1 && level <= build.classes[0].level) return level;
  if (level === 1 && isStartingClass(feature, build)) return 1;
  return undefined;
}

function ruleLevel(feature: PcFeature, build: PcBuild, catalog?: PcFeatureCatalogEntry): number | undefined {
  if (isStartingOrigin(feature)) return 1;
  // Feat and optional-feature levels describe prerequisites.
  if (feature.category === "feat" || catalog?.kind === "feat" || catalog?.kind === "optionalFeature") return undefined;
  if (feature.source.book && !catalog) return undefined;
  if (catalog?.kind === "class" && isStartingClass(feature, build)) return 1;
  if (isClassFeature(feature)) return characterClassLevel(feature, build, feature.level);
  return undefined;
}

export function featureEntries(sheet: PcSheet, options: ReadonlyMap<number, PcCatalogOptionDetail> = new Map()): FeatureEntry[] {
  const { build, featureCatalog } = sheet;
  const catalog = (id?: number) => id === undefined ? undefined : featureCatalog?.[id];
  const pools = sheet.calculated.pools;
  const superiorityDice = new Set(pools.filter(pool => /^superiority dice(?: \(d\d+\))?$/i.test(pool.label.trim())).map(pool => pool.id));
  const acquired = acquiredFeatures(build.features, sheet.legacyFeatures);
  const dormant = pcMonk(build)?.dormant;
  const directOptions = new Set(acquired.map(feature => feature.source.catalogId));
  const fixedOriginFeats = new Set([build.species, build.background].flatMap(origin => catalog(origin?.catalogId)?.grantedFeatIds ?? []));
  const pickedLevels = new Map<number, number>();
  const entries: FeatureEntry[] = [];

  for (const feature of acquired) {
    const option = catalog(feature.source.catalogId);
    const isResource = ["superiority dice", "combat superiority"].includes(normalizedName(feature.name));
    const sharesDice = !isResource && feature.poolIds?.some(id => superiorityDice.has(id));
    const maneuver = feature.combatManeuver ?? (option?.family === "maneuver" || option?.family === undefined && sharesDice);
    const family = maneuver ? "maneuver" : option?.family === "maneuver" ? undefined : option?.family;
    const timelineLevel = pcFeatureAwardLevel(build, feature, options) ?? ruleLevel(feature, build, option);
    entries.push({
      feature, family, timelineLevel, reference: isBuildReference(feature, build),
      ...(dormant?.has(feature.id) ? { inactiveDiscipline: true } : {}),
    });
    for (const choice of feature.choices) {
      const progression = option?.progression?.find(entry => entry.key === choice.key);
      for (const selection of choice.selections) {
        if (selection.catalogId === undefined) continue;
        const pick = catalog(selection.catalogId);
        if (!pick) continue;
        const starterFeat = pick.originFeat && isStartingOrigin(feature);
        const timeline = progression
          ? characterClassLevel(feature, build, progression.level)
          : starterFeat || pick.family ? timelineLevel : undefined;
        if (timeline !== undefined) {
          const previous = pickedLevels.get(selection.catalogId) ?? timeline;
          pickedLevels.set(selection.catalogId, Math.min(previous, timeline));
        }
        const progressionFeat = pick.kind === "feat" && progression !== undefined;
        if (directOptions.has(selection.catalogId) || !pick.family && !starterFeat && !progressionFeat) continue;
        const poolIds = pick.family === "maneuver" ? feature.poolIds?.filter(id => superiorityDice.has(id)) : undefined;
        // The pick's rules are stored on its parent, so this row opens the source feature for edits.
        entries.push({
          feature: {
            id: `choice:${JSON.stringify([feature.id, choice.key, selection.key])}` as PcFeatureId,
            name: selection.label, source: { name: feature.name }, category: pick.kind === "feat" ? "feat" : feature.category,
            choices: [], paragraphs: selection.paragraphs ?? [], poolIds,
          },
          parentId: feature.id, family: pick.family,
          reference: false, timelineLevel: timeline,
        });
      }
    }
  }

  return entries.map(entry => {
    const { feature } = entry;
    if (entry.parentId || feature.acquiredAtLevel !== undefined || feature.source.catalogId === undefined) return entry;
    const id = feature.source.catalogId;
    const pickedLevel = pickedLevels.get(id);
    if (catalog(id)?.originFeat && fixedOriginFeats.has(id)) return { ...entry, timelineLevel: 1 };
    return pickedLevel === undefined ? entry : { ...entry, timelineLevel: pickedLevel };
  });
}

type FeatureGroup = { label: string; entries: FeatureEntry[] };
const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
const noLevel = PC_LIMITS.level + 1;

export function sortedFeatures(entries: FeatureEntry[], sort: FeatureSort = "name"): FeatureEntry[] {
  return [...entries].sort((left, right) => {
    if (sort === "level") {
      const difference = (left.timelineLevel ?? noLevel) - (right.timelineLevel ?? noLevel);
      if (difference) return difference;
    }
    return compareNames(left.feature.name, right.feature.name);
  });
}

export function groupFeatures(entries: FeatureEntry[], view: FeatureView, sourceSort: FeatureSort): FeatureGroup[] {
  const ordered = sortedFeatures(entries, view === "source" ? sourceSort : "name");
  if (view === "level") {
    const levels = [...new Set(ordered.map(entry => entry.timelineLevel ?? noLevel))].sort((a, b) => a - b);
    return levels.map(level => ({
      label: level === noLevel ? "General features" : `Level ${level}`,
      entries: ordered.filter(entry => (entry.timelineLevel ?? noLevel) === level),
    }));
  }
  return SOURCES.map(({ label, family, categories }) => ({
    label,
    entries: ordered.filter(entry => family ? entry.family === family : !entry.family && categories?.includes(entry.feature.category)),
  })).filter(group => group.entries.length > 0);
}
