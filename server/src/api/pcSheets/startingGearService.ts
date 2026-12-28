import type { PoolConnection } from "mysql2/promise";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingChoices } from "shared/DTO/pcSheets/startingGear.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { startingAward, type StartingCatalog } from "shared/domain/encounters/dnd5e/startingGear/award.js";
import { startingOrigin, startingParts } from "shared/domain/encounters/dnd5e/startingGear/packages.js";
import { fetchItemsByNameOrAlias } from "../compendium/items/itemModel.js";
import { readPcCatalogOption } from "../compendium/pcCatalog/pcCatalogOptionModel.js";

/** Called after the character lock. Equipment comes from the visible class and background, even when a GM confirms it. */
export async function resolveStartingGear(connection: PoolConnection, sheet: PcSheet, choices: PcStartingChoices): Promise<StartingCatalog> {
  const { campaignId } = sheet.context;
  const options = new Map<number, PcCatalogOptionDetail>();
  for (const part of startingParts) {
    const optionId = startingOrigin(sheet, part)?.catalogId;
    if (optionId === undefined || choices[part]?.optionId !== optionId) continue;
    const option = await readPcCatalogOption({ campaignId, optionId }, connection);
    if (option) options.set(optionId, option);
  }
  const award = startingAward(sheet, choices, options);
  if (!award.ok) return { options, items: [] };
  const names = [...new Set(award.bundle.items.flatMap(row => row.link?.name ?? []))];
  const visible = await fetchItemsByNameOrAlias(connection, names, { campaignId, isGm: false });
  // If a printing is absent or hidden, keep the package's own label as an unlinked row.
  return { options, items: visible.byName.filter(row => row.import_key && !row.locally_edited && row.kind === "concrete") };
}
