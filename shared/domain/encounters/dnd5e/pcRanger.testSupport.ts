import type { PcBuild, PcClassId, PcFeatureId, PcManualPoolId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcMasteryMark } from "./pcMastery.js";
import { pcRangerGrants } from "./pcRanger.js";
import { initialPcBuild, projectPcSheet } from "./pcSheet.js";
import { pcSpellMark } from "./pcSpellGrants.js";

export const favored = "favored" as PcManualPoolId;
export const tireless = "tireless" as PcManualPoolId;
export const printed = { classes: new Set([1, 2, 3]), mark: 11, tireless: 20, ranger: 1, beastMaster: 30, companion: 31, hunter: 2, beastMastery: 32, petSpecialization: 33, heading: 34,
  olderBeastMaster: 35, olderHeading: 36, bond: 37, olderCompanion: 38, drakewarden: 39, drakeHeading: 40, drake: 41, fang: 42, breath: 43, perfected: 44, training: 45, fury: 46, share: 47, olderTraining: 48, olderFury: 49, olderShare: 50 };

export const companion = "companion" as PcFeatureId;
/** The revised Beast Master's level 3 feature with its saved answer, as the import and the Build dialog leave it. */
export function beastMaster(sheet: PcSheet, form: string | undefined = "beast-of-the-land"): PcSheet {
  const build = structuredClone(sheet.build);
  const [entry] = build.classes;
  entry.subclass = { catalogId: printed.beastMaster, name: "Beast Master", choices: [] };
  build.features.push({ id: companion, classId: entry.id, level: 3, name: "Primal Companion", category: "subclass", poolIds: [], paragraphs: [],
    source: { catalogId: printed.companion, name: "Primal Companion", applied: [PC_AWARD_MARK + "class:" + entry.id] },
    choices: form ? [{ key: "branch.primal-companion", selections: [{ key: form, label: form }] }] : [] });
  for (const [level, catalogId, name] of [[7, printed.training, "Exceptional Training"], [11, printed.fury, "Bestial Fury"], [15, printed.share, "Share Spells"]] as const) {
    if (entry.level >= level) build.features.push({ id: ("beast" + level) as PcFeatureId, classId: entry.id, level, name,
      category: "subclass", poolIds: [], paragraphs: [], choices: [],
      source: { catalogId, name, applied: [PC_AWARD_MARK + "subclass:" + entry.id] } });
  }
  return rebuilt(sheet, build);
}
/** The 2014 Beast Master that either parent borrows, with the answer of its level 3 feature and the companion that answer gave. */
export function olderMaster(sheet: PcSheet, kind: "phb" | "tce", form = "beast-of-the-land"): PcSheet {
  const build = structuredClone(sheet.build);
  const [entry] = build.classes;
  entry.subclass = { catalogId: printed.olderBeastMaster, name: "Beast Master", choices: [] };
  const answer = kind === "phb" ? "printed" : "replacement";
  const choice = "replaces-ranger-s-companion";
  const name = kind === "phb" ? "Ranger's Companion" : "Primal Companion";
  const heading = "older-heading" as PcFeatureId;
  const shared = { classId: entry.id, level: 3, category: "subclass" as const, poolIds: [], paragraphs: [] };
  build.features = build.features.filter(row => row.id !== companion);
  build.features.push({ ...shared, id: heading, name: "Beast Master", choices: [{ key: `branch.${choice}`, selections: [{ key: answer, label: name }] }],
    source: { catalogId: printed.olderHeading, name: "Beast Master", applied: [PC_AWARD_MARK + "subclass:" + entry.id] } },
  { ...shared, id: companion, name, source: { catalogId: kind === "phb" ? printed.bond : printed.olderCompanion, name },
    from: { ref: `feature:${heading}`, choice: `${choice}-${answer}` },
    choices: kind === "tce" ? [{ key: "branch.primal-companion", selections: [{ key: form, label: form }] }] : [] });
  for (const [level, catalogId, title] of [[7, printed.olderTraining, "Exceptional Training"], [11, printed.olderFury, "Bestial Fury"], [15, printed.olderShare, "Share Spells"]] as const) {
    if (entry.level >= level) build.features.push({ id: ("older" + level) as PcFeatureId, classId: entry.id, level, name: title,
      category: "subclass", poolIds: [], paragraphs: [], choices: [],
      source: { catalogId, name: title, applied: [PC_AWARD_MARK + "subclass:" + entry.id] } });
  }
  return rebuilt(sheet, build);
}
/** A Warcraft Hunter with two answered weapon masteries: Beast Mastery, or Survival with the borrowed revised subclass. */
export function petHunter(level = 6, survival = false): PcSheet {
  const base = beastMaster(rangerFixture(level), "");
  const build = structuredClone(base.build);
  const [entry] = build.classes;
  Object.assign(entry.origin, { catalogId: printed.hunter, name: "Hunter", applied: [...entry.origin.applied ?? [], pcMasteryMark("weapon-mastery-1")],
    choices: [{ key: "weapon-mastery-1", selections: [{ key: "weapon:longbow", label: "Longbow" }, { key: "weapon:shortsword", label: "Shortsword" }] }] });
  if (!survival) entry.subclass!.catalogId = printed.beastMastery;
  if (!survival && level >= 6) build.features.push({ id: "pets" as PcFeatureId, classId: entry.id, level: 6, name: "Pet Specialization", category: "class",
    poolIds: [], paragraphs: [], choices: [],
    source: { catalogId: printed.petSpecialization, name: "Pet Specialization", applied: [PC_AWARD_MARK + "subclass:" + entry.id] } });
  return rebuilt(base, build);
}
/** The sheet after its build changed, with the grants the server would read from it. */
export const rebuilt = (sheet: PcSheet, build: PcBuild, play = sheet.play) => projectPcSheet({ ...sheet, build, play, inventory: sheet.inventory.items,
  currentHp: sheet.vitals.currentHp, ranger: pcRangerGrants(build, printed, play.drake) });

export function rangerFixture(level = 10, wis = 16) {
  const entity: DnD5eEntityDetails = {
    templateId: 7, name: "Iris", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
    abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis, cha: 12 },
    speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
  };
  const build = initialPcBuild(entity);
  build.training.armor = ["Light", "Medium", "Shield"];
  const classId = "ranger" as PcClassId;
  const id = "mark" as PcSpellId;
  const origin = { catalogId: 1, name: "Ranger", book: "XPHB", catalogRevision: 1 };
  build.classes.push({ id: classId, hitDie: 10, level, spellcasting: "half", rulesClass: "ranger",
    origin: { ...origin, choices: [], applied: [pcSpellMark(id, "old-line", 1, "classLevel")] } });
  build.pools.push({ id: favored, label: "Favored Enemy", source: origin, resourceKey: "favored-enemy", capacity: 0,
    scaling: { kind: "table", by: "classLevel", classId, table: [2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,6,6,6,6] },
    recovery: [{ on: "long", kind: "all" }] });
  build.spellSources.push({ id: "source" as PcSpellSourceId, origin, classId, ability: "wis", spells: [
    { id, name: "Hunter's Mark", source: "XPHB", spellId: printed.mark, level: 1, availability: "alwaysPrepared",
      details: { castingTime: "1 bonus action", range: "90 feet", duration: "1 hour", concentration: true, components: "V", paragraphs: [] } },
  ] });
  if (level >= 10) {
    const source = { catalogId: printed.tireless, name: "Tireless", applied: [PC_AWARD_MARK + "class:" + classId] };
    build.features.push({ id: "ten" as PcFeatureId, classId, level: 10, name: source.name, source, category: "class",
      poolIds: [tireless], choices: [], paragraphs: [] });
    build.pools.push({ id: tireless, label: source.name, source, resourceKey: "tireless", capacity: 0,
      scaling: { kind: "formula", classId, by: "proficiency", factor: 0, ability: "wis", minimum: 1 },
      recovery: [{ on: "long", kind: "all" }] });
  }
  return projectPcSheet({ entity, build, ranger: pcRangerGrants(build, printed), context: {
    campaignId: 3, authority: { kind: "persistent" },
    capabilities: { editBuild: true, commands: ["cast", "rest", "tireless", "spendPool", "primalBeast", "setHp", "setExhaustion", "setConditions"], liveActions: false },
  } });
}

/** The FTD subclass on a revised Ranger with the awarded feature counters. */
export function drakewarden(level = 15) {
  const sheet = rangerFixture(level);
  const build = structuredClone(sheet.build);
  const [entry] = build.classes;
  entry.subclass = { catalogId: printed.drakewarden, name: "Drakewarden", choices: [] };
  for (const [at, catalogId, name, resourceKey] of [
    [3, printed.drake, "Drake Companion", "drake-companion"], [7, printed.fang, "Bond of Fang and Scale"],
    [11, printed.breath, "Drake's Breath", "drake-s-breath"], [15, printed.perfected, "Perfected Bond", "reflexive-resistance"],
  ] as const) {
    if (level < at) continue;
    const classId = entry.id;
    const source = { name, catalogId };
    const id = resourceKey as PcManualPoolId;
    build.features.push({ id: name as PcFeatureId, name, classId, level: at, category: "subclass", choices: [], paragraphs: [],
      source: { ...source, applied: [PC_AWARD_MARK + "subclass:" + classId] }, poolIds: resourceKey ? [id] : [] });
    if (resourceKey) build.pools.push({ id, label: at === 15 ? "Reflexive Resistance" : name, source, resourceKey, capacity: 0,
      scaling: at === 15 ? { kind: "formula", by: "proficiency", factor: 1, classId } : { kind: "fixed", amount: 1, classId },
      recovery: [{ on: "long", kind: "all" }] });
  }
  return rebuilt(sheet, build);
}
