import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import type { PcSheet, PcSheetCommand, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcCastingOptionId, spellLine } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcSpellListOwners } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import type { WizardBookPick } from "shared/domain/encounters/dnd5e/pcWizard/book.js";
import { wizardClass, wizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { wizardSource } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { repeatedPrinting } from "./spellPrintings.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { fetchListOptionIds, fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { expandedSpellIds } from "src/api/compendium/spells/spellService.js";
import { acquiredSpell } from "./pcBuildResolver.js";

/** Read spell and list as a player even for a GM writing a character. Never take the school's name or level on trust. */
export async function readWizardPick(
  connection: PoolConnection, sheet: PcSheet, { classId, action }: Extract<PcSheetCommand, { kind: "wizardBook" }>,
): Promise<WizardBookPick | undefined> {
  const entry = wizardClass(sheet.build, classId);
  const listId = entry && pcCastingOptionId(entry);
  if (!entry || !listId) return;
  const viewer = { campaignId: sheet.context.campaignId, isGm: false };
  const { spellId } = action;
  const found = await fetchSpellById(connection, spellId, viewer);
  if (!found?.spell.import_key || found.spell.locally_edited) return;
  const spell = { ...acquiredSpell(found), id: randomUUID() as PcSpellId, availability: "preparable" as const };
  if (action.kind === "mastery") {
    const optionId = wizardFeature(sheet.build, entry, "mastery")?.source.catalogId;
    const option = optionId && await readPcCatalogOption({ campaignId: viewer.campaignId, optionId }, connection);
    const key = "spell-mastery-" + spell.level;
    const choice = option && option.choices.find(row => row.key === key);
    if (!choice || choice.kind !== "spell" || !choice.filter.inSpellbook || choice.spellGrant?.terms?.kind !== "atWill") return;
    const masteryLine = spellLine(`${optionId}:spell:choice.${key}.${spellId}`, { name: spell.name, mode: "prepared", spellGrant: choice.spellGrant });
    return { spell, masteryLine };
  }
  if (!(await fetchListOptionIds(connection, viewer, { spellId })).includes(listId)
    && !(await expandedSpellIds(connection, viewer, listId, pcSpellListOwners(sheet.build, entry))).includes(spellId)) return;
  const held = wizardSource(sheet.build, entry)?.spells.filter(row => action.kind === "copy"
    ? row.inSpellbook && row.spellId !== spellId : row.level === 0 && row.id !== action.replace) ?? [];
  if (await repeatedPrinting(connection, viewer.campaignId, held.flatMap(row => row.spellId ?? []), [spellId]) !== undefined) return;
  return { spell };
}
