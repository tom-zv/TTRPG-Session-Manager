import { HOMEBREW_ITEM_SOURCE, validateItemInput, type ItemInput } from "shared/domain/dnd5e/item.js";
import { runCompendiumImport } from "./compendium-import.js";

await runCompendiumImport<ItemInput>({
  kind: "item",
  usage: `Usage
  npm --prefix server run -s import:compendium-item -- [--dry-run] [file|-]
  npm --prefix server run -s import:compendium-item -- --example

Create one concrete D&D 5e Compendium item using the configured server database.
Pass a JSON file relative to the calling directory, or pipe JSON to stdin.
--dry-run validates without connecting to MySQL. An insert prints JSON with insertId and name.
Use import-compendium-item.prompt.md beside this script to convert an item block in a web chat.`,
  example: {
    name: "Lantern of the Last Watch",
    source: HOMEBREW_ITEM_SOURCE,
    category: "wondrous item",
    rarity: "uncommon",
    requiresAttunement: false,
    weightLb: 2,
    aliases: [],
    details: {
      description: "As an action, you can expend 1 charge to cast {@spell Light} from the lantern. It regains all expended charges daily at dawn.",
      charges: 3,
      recharge: "dawn",
      spells: [{ name: "Light" }],
    },
  },
  validate: input => validateItemInput(input),
  async insert(input) {
    const { default: itemService } = await import("src/api/compendium/items/itemService.js");
    // An import is shared and keeps the catalog's default (shown); see shared/domain/compendiumScope.ts.
    return (await itemService.createItem(input, { campaignIds: null, hidden: false }, { isGm: true, campaignId: null })).id;
  },
});
