import type { PcFeature, PcSheet, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import { featureCopyText, optionRecordText, refuse, type UseEvidence } from "./source.js";
import type { UseRefusal } from "./types.js";

// XPHB p. 155. Another printing, an edited feature or a missing choice cannot tell us which cantrip gets the bonus.
const AGONIZING = "06tysz51r3w";
export const agonizingBlast = (feature: PcFeature) => /^agonizing blast$/i.test(feature.source.name.trim());

export const printedAgonizingBlast = (feature: PcFeature) => agonizingBlast(feature) && feature.source.catalogId !== undefined &&
  !feature.sourceParagraphs && featureCopyText(feature) === AGONIZING;

/** The same invocation can be acquired several times, each for a different known cantrip. */
export function blastBonus(sheet: PcSheet, spell: PcSpellView, evidence: UseEvidence): number | UseRefusal {
  const manual = refuse("modified", "Check the Agonizing Blast choice on the sheet and resolve the beams with Damage.");
  const grant = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
  const warlock = sheet.build.classes.find(entry => entry.id === grant?.classId);
  let applies = false;
  for (const feature of sheet.build.features.filter(agonizingBlast)) {
    const id = feature.source.catalogId;
    const [choice] = feature.choices;
    if (id === undefined || !printedAgonizingBlast(feature) ||
      feature.choices.length !== 1 || choice.key !== "spell-rule-1-1" || choice.selections.length !== 1 ||
      choice.selections[0].spellId === undefined) return manual;
    if (evidence.from === "sheet") {
      if (sheet.featureCatalog?.[id]?.origin !== "imported" || (sheet.catalogStates?.[`feature:${feature.id}`] ?? "current") !== "current") return manual;
    } else {
      const option = "spell" in evidence && evidence.agonizing;
      if (!option || option.id !== id || option.origin !== "imported" || optionRecordText(option) !== AGONIZING) return manual;
    }
    if (choice.selections[0].spellId !== spell.spellId) continue;
    if (applies || !warlock || warlock.level < 2 || warlock.origin.name !== "Warlock" || warlock.origin.book !== "XPHB" ||
        warlock.origin.catalogId === undefined || feature.classId !== warlock.id) return manual;
    applies = true;
  }
  return applies ? sheet.calculated.abilities.cha.modifier : 0;
}
