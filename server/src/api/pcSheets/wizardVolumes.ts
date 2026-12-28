import type { PoolConnection } from "mysql2/promise";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { wizardBooks } from "shared/domain/encounters/dnd5e/pcWizard/volumeCatalog.js";
import { readImportedSpellPages } from "src/api/compendium/spells/spellModel.js";
import { acquiredSpell } from "./pcBuildResolver.js";

const printings = (name: string) => ["XPHB", "TCE", "PHB"].map(source => spellKey(name, source));

/** Gear only supplies the immutable book identity. Resolve the printed spells anew under
 * player visibility for projection and for commands, including commands from the GM. */
export async function withWizardPages(connection: PoolConnection, campaignId: number | null, items: PcInventoryRow[]): Promise<PcInventoryRow[]> {
  const names = (row: PcInventoryRow) => row.quantity > 0 && row.copy?.attuned && row.rules?.wizardBook ? wizardBooks[row.rules.wizardBook].pages : [];
  const keys = new Set(items.flatMap(row => names(row).flatMap(printings)));
  if (!keys.size) return items;
  const pages = await readImportedSpellPages(connection, campaignId, [...keys]);
  return items.map(row => {
    const contents = names(row);
    if (!contents.length) return row;
    const wizardPages = contents.flatMap(name => {
      const found = printings(name).map(key => pages.get(key)).find(Boolean);
      return found ? [acquiredSpell(found)] : [];
    });
    return { ...row, wizardPages };
  });
}
