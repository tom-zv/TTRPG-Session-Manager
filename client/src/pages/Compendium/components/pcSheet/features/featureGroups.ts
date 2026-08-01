import type { PcBuild, PcFeatureCatalogEntry, PcFeatureGrant, PcGrantId, PcSheet, PcSpecialFeatureFamily } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { acquiredGrants } from "../play/AcquiredNames.js";

export type FeatureView = "source" | "level";
export type FeatureSort = "name" | "level";

export type FeatureEntry = {
  grant: PcFeatureGrant;
  parentId?: PcGrantId;
  family?: PcSpecialFeatureFamily;
  reference: boolean;
  timelineLevel?: number;
};

const SOURCES: { label: string; family?: PcSpecialFeatureFamily; categories?: PcFeatureGrant["category"][] }[] = [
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

export function featureSourceName(grant: PcFeatureGrant): string | undefined {
  return normalizedName(grant.name) === normalizedName(grant.source.name) ? undefined : grant.source.name;
}

function isBuildReference(grant: PcFeatureGrant, build: PcBuild): boolean {
  if (grant.category === "background") return true;
  if (grant.timing || grant.actionLabel || grant.poolIds?.length) return false;
  const name = normalizedName(grant.name);
  if (grant.category === "class") return build.classes.some(entry => name === normalizedName(entry.origin.name));
  if (grant.category === "subclass") return build.classes.some(entry => entry.subclass && name === normalizedName(entry.subclass.name));
  return grant.category === "species" && name === normalizedName(build.species?.name ?? "")
    && !grant.paragraphs.some(text => text.trim()) && grant.choices.length === 0;
}

const isStartingOrigin = (grant: PcFeatureGrant) => grant.category === "background" || grant.category === "species";
const isClassGrant = (grant: PcFeatureGrant) => grant.category === "class" || grant.category === "subclass";

function isStartingClass(grant: PcFeatureGrant, build: PcBuild): boolean {
  const starting = build.classes.find(entry => entry.id === build.startingClassId);
  return grant.category === "class" && starting !== undefined && (
    grant.source.catalogId !== undefined && grant.source.catalogId === starting.origin.catalogId
    || normalizedName(grant.source.name) === normalizedName(starting.origin.name)
  );
}

function characterClassLevel(grant: PcFeatureGrant, build: PcBuild, level?: number): number | undefined {
  if (level === undefined) return undefined;
  if (build.classes.length === 1 && level <= build.classes[0].level) return level;
  if (level === 1 && isStartingClass(grant, build)) return 1;
  return undefined;
}

function ruleLevel(grant: PcFeatureGrant, build: PcBuild, catalog?: PcFeatureCatalogEntry): number | undefined {
  if (isStartingOrigin(grant)) return 1;
  // Feat and optional-feature levels describe prerequisites.
  if (grant.category === "feat" || catalog?.kind === "feat" || catalog?.kind === "optionalFeature") return undefined;
  if (grant.source.book && !catalog) return undefined;
  if (catalog?.kind === "class" && isStartingClass(grant, build)) return 1;
  if (isClassGrant(grant)) return characterClassLevel(grant, build, grant.level);
  return undefined;
}

export function featureEntries(sheet: PcSheet): FeatureEntry[] {
  const { build, featureCatalog } = sheet;
  const catalog = (id?: number) => id === undefined ? undefined : featureCatalog?.[id];
  const pools = sheet.calculated.pools;
  const superiorityDice = new Set(pools.filter(pool => /^superiority dice(?: \(d\d+\))?$/i.test(pool.label.trim())).map(pool => pool.id));
  const acquired = acquiredGrants(build.features, sheet.legacyFeatures);
  const directOptions = new Set(acquired.map(grant => grant.source.catalogId));
  const fixedOriginFeats = new Set([build.species, build.background].flatMap(origin => catalog(origin?.catalogId)?.grantedFeatIds ?? []));
  const pickedLevels = new Map<number, number>();
  const entries: FeatureEntry[] = [];

  for (const grant of acquired) {
    const option = catalog(grant.source.catalogId);
    const isResource = ["superiority dice", "combat superiority"].includes(normalizedName(grant.name));
    const sharesDice = !isResource && grant.poolIds?.some(id => superiorityDice.has(id));
    const maneuver = grant.combatManeuver ?? (option?.family === "maneuver" || option?.family === undefined && sharesDice);
    const family = maneuver ? "maneuver" : option?.family === "maneuver" ? undefined : option?.family;
    const timelineLevel = grant.acquiredAtLevel ?? ruleLevel(grant, build, option);
    entries.push({
      grant, family, timelineLevel, reference: isBuildReference(grant, build),
    });
    for (const choice of grant.choices) {
      const progression = option?.progression?.find(entry => entry.key === choice.key);
      for (const selection of choice.selections) {
        if (selection.catalogId === undefined) continue;
        const pick = catalog(selection.catalogId);
        if (!pick) continue;
        const starterFeat = pick.originFeat && isStartingOrigin(grant);
        const timeline = progression
          ? characterClassLevel(grant, build, progression.level)
          : starterFeat || pick.family ? timelineLevel : undefined;
        if (timeline !== undefined) {
          const previous = pickedLevels.get(selection.catalogId) ?? timeline;
          pickedLevels.set(selection.catalogId, Math.min(previous, timeline));
        }
        const progressionFeat = pick.kind === "feat" && progression !== undefined;
        if (directOptions.has(selection.catalogId) || !pick.family && !starterFeat && !progressionFeat) continue;
        const poolIds = pick.family === "maneuver" ? grant.poolIds?.filter(id => superiorityDice.has(id)) : undefined;
        // The pick's rules are stored on its parent, so this row opens the source feature for edits.
        entries.push({
          grant: {
            id: `choice:${JSON.stringify([grant.id, choice.key, selection.key])}` as PcGrantId,
            name: selection.label, source: { name: grant.name }, category: pick.kind === "feat" ? "feat" : grant.category,
            choices: [], paragraphs: selection.paragraphs ?? [], poolIds,
          },
          parentId: grant.id, family: pick.family,
          reference: false, timelineLevel: timeline,
        });
      }
    }
  }

  return entries.map(entry => {
    const { grant } = entry;
    if (entry.parentId || grant.acquiredAtLevel !== undefined || grant.source.catalogId === undefined) return entry;
    const id = grant.source.catalogId;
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
    return compareNames(left.grant.name, right.grant.name);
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
    entries: ordered.filter(entry => family ? entry.family === family : !entry.family && categories?.includes(entry.grant.category)),
  })).filter(group => group.entries.length > 0);
}
