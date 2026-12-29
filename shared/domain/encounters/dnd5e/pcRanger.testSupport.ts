import type { PcClassId, PcFeatureId, PcManualPoolId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { favoredEnemyLine, pcRangerGrants } from "./pcRanger.js";
import { initialPcBuild, projectPcSheet } from "./pcSheet.js";
import { pcSpellMark } from "./pcSpellGrants.js";

export const favored = "favored" as PcManualPoolId;
export const tireless = "tireless" as PcManualPoolId;
export const printed = { classes: new Set([1, 2, 3]), mark: 11, tireless: 20 };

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
    origin: { ...origin, choices: [], applied: [pcSpellMark(id, favoredEnemyLine(1), 1, "classLevel")] } });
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
    capabilities: { editBuild: true, commands: ["cast", "rest", "tireless", "spendPool"], liveActions: false },
  } });
}
