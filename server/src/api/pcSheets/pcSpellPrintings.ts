import type { PoolConnection } from "mysql2/promise";
import type { PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { findSteed } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { pcPlantGrowth } from "shared/domain/encounters/dnd5e/pcPlantGrowth.js";
import { readPublishedSpells } from "src/api/compendium/spells/spellModel.js";

/**
 * The spells whose published printing offers more than an ordinary cast. A custom spell is cast normally even if someone
 * gave it a published name. An acquired fixed grant has its own saved, server-owned terms and still works if its catalog
 * entry later becomes private.
 */
async function unpublished(connection: PoolConnection, campaignId: number, spells: PcSpellView[]) {
  const candidates = spells.filter(row => !row.binding && row.spellId !== undefined);
  if (!candidates.length) return [];
  const published = await readPublishedSpells(connection, [...new Set(candidates.map(row => row.spellId!))], campaignId);
  return candidates.filter(spell => {
    const row = published.get(spell.spellId!);
    return !row || spell.level !== row.level || spell.source?.toLowerCase() !== row.source.toLowerCase()
      || spell.name.trim().toLowerCase() !== row.name.toLowerCase();
  });
}

export async function markUnpublished(connection: PoolConnection, campaignId: number, sheet: PcSheet) {
  const steed = !!paladinOf(sheet.build)?.traits.steed;
  const special = sheet.calculated.spells.filter(row => pcPlantGrowth(row) || steed && findSteed(row));
  for (const row of await unpublished(connection, campaignId, special)) row.unpublished = true;
}

/** Whether the special use of a published spell is asked for on a copy that is no longer that printing. */
export async function printingChanged(connection: PoolConnection, campaignId: number, sheet: PcSheet, command: PcSheetCommand) {
  const cast = command.kind === "paladin" && command.action.kind === "summon" ? command.action.cast
    : command.kind === "cast" && command.plantGrowth ? command : undefined;
  const spell = cast && sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  return !!spell && (await unpublished(connection, campaignId, [spell])).length > 0;
}
