import type { PcBuild, PcBuildSave, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "./pcClassRules.js";
import { pcTotalLevel } from "./pcLevels.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { wizardVolumeBuild } from "./pcWizard/volumes.js";
import { pcSpellMarks } from "./pcSpellGrants.js";

type Preparation = NonNullable<PcBuildSave["levelPreparation"]>;

/** Plan against the final, resolved level, including its new book awards. Nothing is written until
 * every ordinary setPrepared check has succeeded. A later failure discards the whole tentative list. */
export function planLevelPreparation(
  previous: PcBuild | null, sheet: PcSheet, { classId, spellIds }: Preparation,
): { play: PcPlayState } | { issue: string } {
  const build = wizardVolumeBuild(sheet.build, sheet.inventory.items);
  const entry = build.classes.find(row => row.id === classId);
  const before = previous?.classes.find(row => row.id === classId);
  const record = build.levels?.at(-1);
  const [source, other] = build.spellSources.filter(row => row.classId === classId && !row.featureId);
  if (!entry || !source || other || record?.classId !== classId || record.level !== pcTotalLevel(build)
    || record.level !== 1 + (previous ? pcTotalLevel(previous) : 0) || entry.level !== (before?.level ?? 0) + 1) {
    return { issue: "Choose spells for the class gaining this level." };
  }
  const casting = classCasting(entry);
  if (casting.knowsSpells || casting.maxSpellLevel < 1 || !spellIds.length || new Set(spellIds).size !== spellIds.length) {
    return { issue: "Choose different, preparable spells for this class." };
  }
  const old = previous?.spellSources.find(row => row.id === source.id && row.classId === classId && !row.featureId);
  const gifts = new Set(pcSpellMarks(entry.subclass).map(mark => mark.id));
  const owned = sheet.build.spellSources.find(row => row.id === source.id);
  let play = sheet.play;
  for (const spellId of spellIds) {
    const [spell, duplicate] = source.spells.filter(row => row.spellId === spellId && row.availability === "preparable" && !row.binding);
    const retained = old?.spells.some(row => row.id === spell?.id && row.spellId === spellId && row.availability === "preparable" && !row.binding);
    const page = spell && casting.book && (gifts.has(spell.id) || !owned?.spells.includes(spell));
    if (!spell || duplicate || play.preparedSpellIds.includes(spell.id) || (casting.book && !spell.inSpellbook)
      || !(record.spells.includes(spellId) || retained || page)) {
      return { issue: "Choose an unprepared spell on this class’s list or in its spellbook." };
    }
    const result = applyPcSheetCommand({ ...sheet, play }, {
      kind: "setPrepared", prepared: true, sourceId: source.id, spellId: spell.id,
      expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    });
    if (!result.ok) return { issue: result.issue.kind === "invalid" ? result.issue.issues[0].message : result.issue.message };
    if (!result.change.play) return { issue: "The preparation is unavailable. Check your spell choices." };
    play = result.change.play;
  }
  return { play };
}
