import type { PcFeature, PcSheet, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import { featureCopyText, optionRecordText, refuse, type UseEvidence } from "./source.js";
import type { UseRefusal } from "./types.js";

// XPHB p. 155. Another printing, an edited feature or a missing choice cannot tell us which cantrip gets the bonus.
const LEGACY_AGONIZING = "0xvnlk7ppgh"; // PHB p. 110, Eldritch Blast only.
const TOME = "0xxntujwic0";
const AGONIZING = "06tysz51r3w";
export const agonizingBlast = (feature: PcFeature) => /^agonizing blast$/i.test(feature.source.name.trim());

export const printedAgonizingBlast = (feature: PcFeature) => agonizingBlast(feature) && feature.source.catalogId !== undefined &&
  !feature.sourceParagraphs && featureCopyText(feature) === AGONIZING;

/** A Tome cantrip belongs to the Warlock through its granting feature. A lineage
 * grant of the same catalog spell does not confer that class. */
export function tomeGrant(sheet: PcSheet, spell: PcSpellView) {
  const source = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
  return sheet.build.features.find(entry => entry.id === source?.featureId && entry.source.name === "Pact of the Tome");
}

function verified(sheet: PcSheet, feature: PcFeature, evidence: UseEvidence, key: "agonizing" | "tome", text: string) {
  const id = feature.source.catalogId;
  if (id === undefined || feature.sourceParagraphs || featureCopyText(feature) !== text) return false;
  if (evidence.from === "sheet") {
    return sheet.featureCatalog?.[id]?.origin === "imported" && (sheet.catalogStates?.[`feature:${feature.id}`] ?? "current") === "current";
  }
  const option = "spell" in evidence && evidence[key];
  return !!option && option.id === id && option.origin === "imported" && optionRecordText(option) === text;
}

/** The same invocation can be acquired several times, each for a different known cantrip. */
export function blastBonus(sheet: PcSheet, spell: PcSpellView, evidence: UseEvidence): number | UseRefusal {
  const manual = refuse("modified", "Check the Agonizing Blast choice on the sheet and resolve the damage manually.");
  const grant = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
  // A species choice can grant a second copy of a selected Warlock spell.
  // Use the grant being cast, even when both copies name the same catalog ID.
  const lineage = !grant?.classId && sheet.build.features.some(entry => entry.id === grant?.featureId && entry.from?.ref === "species");
  const tome = tomeGrant(sheet, spell);
  const warlock = sheet.build.classes.find(entry => entry.id === (tome?.classId ?? grant?.classId));
  let applies = false;
  for (const feature of sheet.build.features.filter(agonizingBlast)) {
    if (spell.name !== "Eldritch Blast" && verified(sheet, feature, evidence, "agonizing", LEGACY_AGONIZING)) continue;
    const [choice] = feature.choices;
    if (!verified(sheet, feature, evidence, "agonizing", AGONIZING) ||
      feature.choices.length !== 1 || choice.key !== "spell-rule-1-1" || choice.selections.length !== 1 ||
      choice.selections[0].spellId === undefined) return manual;
    if (choice.selections[0].spellId !== spell.spellId || lineage) continue;
    if (tome && (!verified(sheet, tome, evidence, "tome", TOME) || !tome.choices.some(row =>
      row.key === "spells-1-known-_-1" && row.selections.some(pick => pick.spellId === spell.spellId)))) return manual;
    if (applies || !warlock || warlock.level < 2 || warlock.origin.name !== "Warlock" || warlock.origin.book !== "XPHB" ||
        warlock.origin.catalogId === undefined || feature.classId !== warlock.id) return manual;
    applies = true;
  }
  return applies ? sheet.calculated.abilities.cha.modifier : 0;
}
