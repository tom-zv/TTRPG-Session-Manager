import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { buildSpellLookup, resolveSpell, spellKey } from "shared/domain/dnd5e/spell.js";
import type { PcGrantSpell } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { fetchSpellRefIndex, readVisibleSpellIds } from "./spellModel.js";

/**
 * The spell each of an option's grants names, by the players' rule: undefined when the campaign cannot use it. The one
 * rule for what a save gives (`findGrantSpell`) and what a player reads of the option. Reads the whole list at once.
 */
export async function findGrantSpellIds(
  db: Parameters<typeof fetchSpellRefIndex>[0], campaignId: number | null, option: Pick<PcCatalogOptionDetail, "origin">,
  grants: readonly Pick<PcGrantSpell, "name" | "source" | "choice">[],
): Promise<(number | undefined)[]> {
  const lookup = buildSpellLookup(await fetchSpellRefIndex(db, [...new Set(grants.map(({ name }) => name.trim()))]));
  const named = grants.map(({ name, source, choice }) => {
    // The index includes hidden and out-of-campaign spells. A match must pass its own visibility check below.
    const exact = resolveSpell(lookup, { name, source });
    if (exact) return exact.id;
    if (option.origin !== "imported" || choice !== undefined || source?.trim().toLowerCase() !== "phb") return undefined;
    // Only a live canonical name qualifies, never an alias or a former name. Verify its immutable import identity too.
    const candidates = lookup.byName.get(name.trim().toLowerCase())?.filter(row => row.source.trim().toLowerCase() === "xphb");
    return candidates?.length === 1 && candidates[0].importKey === spellKey(name.trim(), "XPHB") ? candidates[0].id : undefined;
  });
  const visible = await readVisibleSpellIds(db, named.filter(id => id !== undefined), { isGm: false, campaignId });
  return named.map(id => id !== undefined && visible.has(id) ? id : undefined);
}
