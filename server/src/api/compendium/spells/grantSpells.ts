import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { buildSpellLookup, resolveSpell, spellKey } from "shared/domain/dnd5e/spell.js";
import type { PcGrantSpell } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { revisedGrantClass } from "shared/domain/encounters/dnd5e/pcAcquire/revisedSpells.js";
import { fetchSpellRefIndex, readVisibleSpellIds } from "./spellModel.js";

/**
 * The spell each of an option's grants names, by the players' rule: undefined when the campaign cannot use it. The one
 * rule for what a save gives (`findGrantSpell`) and what a player reads of the option. Reads the whole list at once.
 */
export async function findGrantSpellIds(
  db: Parameters<typeof fetchSpellRefIndex>[0], campaignId: number | null, option: PcCatalogOptionDetail,
  grants: readonly Pick<PcGrantSpell, "name" | "source" | "choice">[],
): Promise<({ id: number; revisedId?: number } | undefined)[]> {
  const lookup = buildSpellLookup(await fetchSpellRefIndex(db, [...new Set(grants.map(({ name }) => name.trim()))]));
  const owner = revisedGrantClass(option);
  const mayRevise = owner !== undefined;
  const named = grants.map(({ name, source, choice }) => {
    // The index includes hidden and out-of-campaign spells. A match must pass its own visibility check below.
    const original = resolveSpell(lookup, { name, source });
    const exact = original?.id;
    // A GM's own PHB spell, alias or edited printing is an intentional reference.
    if (owner === "Ranger" && original && (original.edited || original.importKey !== spellKey(name, source))) return { id: exact };
    if ((exact !== undefined && !mayRevise) || (option.origin !== "imported" && !option.inheritedFeySpells) || choice !== undefined
      || source?.trim().toLowerCase() !== "phb") return { id: exact };
    // Only a live canonical name qualifies, never an alias or a former name. Verify its immutable import identity too.
    const candidates = lookup.byName.get(name.trim().toLowerCase())?.filter(row => row.source.trim().toLowerCase() === "xphb");
    const revised = candidates?.length === 1 && candidates[0].importKey === spellKey(name.trim(), "XPHB") ? candidates[0].id : undefined;
    return { id: exact ?? revised, revisedId: mayRevise ? revised : undefined };
  });
  const ids = named.flatMap(({ id, revisedId }) => [id, revisedId]).filter(id => id !== undefined);
  const visible = await readVisibleSpellIds(db, ids, { isGm: false, campaignId });
  // Never use a second printing to bypass a hidden exact match. A visible original remains usable on its own.
  return named.map(({ id, revisedId }) => id === undefined || !visible.has(id) ? undefined
    : { id, ...revisedId !== undefined && visible.has(revisedId) && { revisedId } });
}
