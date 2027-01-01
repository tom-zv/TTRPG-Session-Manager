import type { PcCalculatedSheet, PcClassId, PcFeatureId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcFeatureNumbers } from "shared/domain/encounters/dnd5e/pcFeatureValues.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { calculatePcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { poolClasses, poolNeedsClass } from "shared/domain/encounters/dnd5e/pcClassRules.js";

/**
 * What a class level raised that the sheet applies by itself: a counter, a die, a number. A level that gives nothing else
 * has no feature or plan line to record, so this is what its finished stop shows instead of asking the player to add it.
 */

/** A counter this class's level sizes: its own uses, its Pact Magic and the spell slots. */
const sizedBy = (pool: PcPoolView, classId: PcClassId) => pool.kind === "slot" || pool.kind === "pact" && pool.classId === classId
  || pool.kind === "manual" && (poolClasses(pool.scaling).some(sharer => sharer.classId === classId)
    || pool.scaling?.classId === classId && poolNeedsClass(pool.scaling));

const uses = (pool: PcPoolView | undefined) => pool === undefined ? "0" : pool.unlimited ? "unlimited" : String(pool.capacity);

function classNumbers(classId: PcClassId, calculated: PcCalculatedSheet, build: PcSheet["build"], earlier: PcSheet["build"]): Map<string, { label: string; value: string }> {
  const numbers = new Map<string, { label: string; value: string }>();
  for (const pool of calculated.pools) {
    if (pool.kind === "manual" && !earlier.pools.some(entry => entry.id === pool.id)) continue;
    if (sizedBy(pool, classId)) numbers.set(`pool:${pool.id}`, { label: pool.kind === "pact" ? "Pact Magic slots" : pool.label, value: uses(pool) });
    if (pool.kind === "pact" && pool.classId === classId) numbers.set(`pactLevel:${pool.id}`, { label: "Pact Magic slot level", value: String(pool.slotLevel) });
  }
  numbers.set("attacks", { label: "Attacks per Attack action", value: String(calculated.attacksPerAction) });
  for (const [mode, distance] of Object.entries(calculated.speeds)) {
    if (typeof distance === "number") numbers.set(`speed:${mode}`, { label: mode === "walk" ? "Speed" : `${mode} speed`, value: `${distance} ft` });
  }
  for (const source of build.spellSources.filter(entry => entry.classId === classId)) {
    const row = calculated.spellPreparation.find(entry => entry.sourceId === source.id);
    if (row?.limit !== undefined) numbers.set(`prepared:${source.id}`, { label: row.known ? "Spells known" : "Prepared spells", value: String(row.limit) });
    if (row?.cantripLimit !== undefined) numbers.set(`cantrips:${source.id}`, { label: "Cantrips", value: String(row.cantripLimit) });
  }
  for (const feature of earlier.features.filter(entry => entry.classId === classId)) {
    pcFeatureNumbers(feature, build, calculated).forEach((value, index) =>
      numbers.set(`feature:${feature.id}:${index}`, { label: feature.name, value }));
  }
  return numbers;
}

/**
 * The build as it was once `characterLevel` was taken: each class without the levels recorded after it, so a class taken
 * later does not share the slot table yet. A level with no record counts as taken before.
 */
function buildAt(build: PcSheet["build"], characterLevel: number): PcSheet["build"] {
  const total = pcTotalLevel(build);
  const later = (build.levels ?? []).filter(record => record.level > characterLevel && record.level <= total);
  return {
    ...build,
    classes: build.classes.map(entry => ({ ...entry, level: entry.level - later.filter(record => record.classId === entry.id).length }))
      .filter(entry => entry.level > 0),
    ...(build.levels ? { levels: build.levels.filter(record => record.level <= characterLevel) } : {}),
  };
}

function earlierGrants(build: PcSheet["build"], level: number, awards?: ReadonlyMap<PcFeatureId, number | undefined>) {
  const features = build.features.filter(feature => (awards?.get(feature.id) ?? feature.acquiredAtLevel ?? 0) < level);
  const pools = build.pools.filter(pool => {
    const source = pool.source.catalogId;
    const owners = build.features.filter(feature => source === undefined ? feature.poolIds?.includes(pool.id) : feature.source.catalogId === source);
    return owners.length === 0 || owners.some(feature => features.includes(feature));
  });
  return { ...build, features, pools };
}

/**
 * The changes `characterLevel` made by taking the class from `classLevel - 1` to `classLevel`, as "Action Surge 1 → 2".
 * Ability scores, items and the proficiency bonus stay as they are on both sides, so a number that moves only with the
 * character level is not the class's gain.
 */
export function levelGains(sheet: PcSheet, classId: PcClassId, classLevel: number, characterLevel: number,
  history?: { previous: PcSheet["build"] } | { awardLevels: ReadonlyMap<PcFeatureId, number | undefined> }): string[] {
  if (classLevel < 2) return [];
  const then = buildAt(sheet.build, characterLevel);
  // Drafts know exactly which IDs existed. For recorded levels follow the source, not a counter's display name
  // or a later feature that merely spends it.
  const earlier = history && "previous" in history ? history.previous : earlierGrants(then, characterLevel, history?.awardLevels);
  const at = (level: number) => ({ ...then, classes: then.classes.map(entry => entry.id === classId ? { ...entry, level } : entry) });
  const calculate = (build: PcSheet["build"]) => calculatePcSheet(sheet.entity, build, sheet.play, sheet.inventory.items);
  const afterBuild = at(classLevel);
  const after = calculate(afterBuild);
  const beforeBuild = { ...at(classLevel - 1), proficiencyOverride: after.proficiency };
  const before = classNumbers(classId, calculate(beforeBuild), beforeBuild, earlier);
  // The feature that brings a counter on this level is listed by name already.
  const brought = new Set(then.features.filter(feature => history && "previous" in history ? !earlier.features.some(held => held.id === feature.id)
    : (history?.awardLevels.get(feature.id) ?? feature.acquiredAtLevel) === characterLevel).flatMap(feature => feature.poolIds ?? []).map(id => `pool:${id}`));
  const changed = new Map<string, string[]>();
  for (const [key, { label, value }] of classNumbers(classId, after, afterBuild, earlier)) {
    // A counter the lower level did not have yet (a first slot of a new level) was at none.
    const was = before.get(key)?.value ?? (key.startsWith("pool:") ? "0" : undefined);
    if (was === value || was === "0" && brought.has(key)) continue;
    // Entries that show one number (a die every maneuver rolls) are named together.
    const change = was === undefined ? value : `${was} → ${value}`;
    changed.set(change, [...new Set([...changed.get(change) ?? [], label])]);
  }
  return [...changed].map(([change, labels]) => `${labels.join(", ")} ${change}`);
}

const proficiencyAt = (level: number) => 2 + Math.floor((level - 1) / 4);

/** The proficiency bonus a character level raises, unless the player set their own. */
export function proficiencyGain(build: PcSheet["build"], level: number): string | undefined {
  if (build.proficiencyOverride !== undefined || level < 2 || proficiencyAt(level) === proficiencyAt(level - 1)) return undefined;
  return `Proficiency bonus +${proficiencyAt(level - 1)} → +${proficiencyAt(level)}`;
}

/** Proficiency accompanies a class gain, but never fills a gap in the class progression on its own. */
export function levelSummaryGains(sheet: PcSheet, classId: PcClassId, classLevel: number, level: number, history: Parameters<typeof levelGains>[4]) {
  const gains = levelGains(sheet, classId, classLevel, level, history);
  const bonus = proficiencyGain(sheet.build, level);
  return gains.length && bonus ? [...gains, bonus] : gains;
}
