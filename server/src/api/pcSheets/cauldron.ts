import type { PoolConnection } from "mysql2/promise";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { CAULDRON_SPELL, isBubblingCauldron, potionFits } from "shared/domain/encounters/dnd5e/bubblingCauldron.js";
import { fetchArtificerItems } from "../compendium/items/itemModel.js";
import { fetchSpellById } from "../compendium/spells/spellModel.js";

/** The catalog, rather than a carried item's display name, determines what the liquid can duplicate. */
export async function visibleCauldronPotion(connection: PoolConnection, campaignId: number, itemId: number | undefined) {
  if (!itemId) return;
  const [row] = await fetchArtificerItems(connection, campaignId, { ids: [itemId] });
  return row && potionFits(row) ? row : undefined;
}

export async function resolveCauldron(connection: PoolConnection, sheet: PcSheet, command: PcSheetCommand) {
  const { campaignId } = sheet.context;
  if (command.kind === "cauldron" && command.action.type === "withdraw") {
    return { potion: await visibleCauldronPotion(connection, campaignId, sheet.play.cauldron?.potionId) };
  }
  if (command.kind !== "cast") return;
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  if (!isBubblingCauldron(spell) || !spell?.spellId) return;
  const record = await fetchSpellById(connection, spell.spellId, { campaignId, isGm: false });
  if (!record || record.spell.locally_edited || record.spell.import_key !== spellKey(CAULDRON_SPELL, "XPHB")) return;
  return { cauldronSpell: true as const, potion: await visibleCauldronPotion(connection, campaignId, command.potionId) };
}
