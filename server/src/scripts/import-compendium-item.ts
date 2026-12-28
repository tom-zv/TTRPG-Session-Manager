import { HOMEBREW_ITEM_SOURCE, validateItemInput, type ItemInput } from "shared/domain/dnd5e/item.js";
import { runCompendiumImport } from "./compendium-import.js";

await runCompendiumImport<ItemInput>({
  kind: "item",
  usage: `Players in every campaign can see the item immediately on insert.
For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Supply one D&D 5e JSON object. File paths are relative to the calling directory.
For piped stdin, pass - or omit the file.

Offline validation and example (no database connection)
  npm --prefix server run -s import:compendium-item -- --example
  npm --prefix server run -s import:compendium-item -- --dry-run [file|-]
--example prints a sample object. --dry-run prints normalized JSON without saving.
If you supply a baseItemId, the insert checks it against the catalog.

Insert one concrete item into the configured server database
  npm --prefix server run -s import:compendium-item -- [file|-]
A successful insert prints JSON with insertId and name. Open /compendium?item=<insertId>.
See import-compendium-item.prompt.md beside this script for conversion instructions.`,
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
