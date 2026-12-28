import type { Pool, PoolConnection } from "mysql2/promise";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_NAMED_SPELL_LABEL, pcSpellPairs } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { findGrantSpellIds } from "src/api/compendium/spells/grantSpells.js";

/**
 * An option as a player reads it. It names only the granted spells the campaign can use: the save leaves the others out
 * without a word, and the sheet's preview would ask for each forever. The GM's record stays complete, as the option editor
 * saves it. The server's own texts and stored labels are worded from this one too.
 */
export async function playerOptionRecord(
  db: Pool | PoolConnection, campaignId: number | null, option: PcCatalogOptionDetail,
): Promise<PcCatalogOptionDetail> {
  const { spellSuggestions } = option.metadata;
  if (!spellSuggestions?.length) return option;
  const found = await findGrantSpellIds(db, campaignId, option, spellSuggestions);
  const record = withoutGrantedSpells(option, index => found[index] !== undefined);
  const revisedSpellNames = spellSuggestions.flatMap(({ name }, index) => found[index]?.revisedId !== undefined ? [name] : []);
  return revisedSpellNames.length ? { ...record, revisedSpellNames } : record;
}

/**
 * The record without the granted spells `usable` leaves out. A grant that gives a different spell when its own is known
 * (`pcSpellPairs`) keeps both packages and their IDs. What the option's rules say in the spell's place is
 * `PC_NAMED_SPELL_LABEL`; its printed text stays as printed.
 */
export function withoutGrantedSpells(option: PcCatalogOptionDetail, usable: (index: number) => boolean): PcCatalogOptionDetail {
  const { metadata } = option;
  const suggestions = metadata.spellSuggestions ?? [];
  const spellSuggestions = suggestions.filter((_, index) => usable(index));
  // Read from the whole record, and sent whether a spell is left out or not: the pair says nothing about that.
  const spellPairs = pcSpellPairs(option);
  const usableNames = new Set(spellSuggestions.map(({ name }) => name.toLowerCase()));
  const unseen = spellPairs.flatMap(pair => [...pair.names].filter(name => !usableNames.has(name)).map(name => ({ pair, name })));
  const record: PcCatalogOptionDetail = {
    ...option, metadata: { ...metadata, spellSuggestions }, spellPairs: spellPairs.map(({ groupId, named, other }) => ({ groupId, named, other })),
  };
  if (unseen.length === 0) return record;

  const says = unseen.map(({ name }) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"));
  const reworded = (label: string) => says.reduce((text, name) => text.replace(name, (_, at: number) =>
    at === 0 ? PC_NAMED_SPELL_LABEL : PC_NAMED_SPELL_LABEL[0].toLowerCase() + PC_NAMED_SPELL_LABEL.slice(1)), label);
  /** The package that names the spell is called by the whole label, whatever stood around the name. */
  const packageLabel = (groupId: string, alternativeId: string, label: string) => {
    const said = reworded(label);
    return said !== label && unseen.some(({ pair }) => pair.groupId === groupId && pair.named === alternativeId) ? PC_NAMED_SPELL_LABEL : said;
  };
  /** Every other label of the rules (a counter's, a value's) and the group a spell is listed under. Training is no spell's: "Light" armor stays. */
  const relabelled = <T>(value: T): T => {
    if (Array.isArray(value)) return value.map(entry => relabelled(entry as unknown)) as T;
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]: [string, unknown]) =>
      [key, key.toLowerCase().endsWith("proficiencies") ? entry : (key === "label" || key === "group") && typeof entry === "string" ? reworded(entry) : relabelled(entry)])) as T;
  };
  const names = new Set(unseen.map(({ name }) => name));
  return {
    ...record,
    metadata: relabelled({
      ...record.metadata,
      groups: metadata.groups?.map(group => ({ ...group, alternatives: group.alternatives.map(entry => ({ ...entry, label: packageLabel(group.id, entry.id, entry.label) })) })),
      spellGroups: metadata.spellGroups?.map(group => group.branch ? { ...group, label: packageLabel(group.branch.groupId, group.branch.alternativeId, group.label) } : group),
    }),
    choices: relabelled(option.choices).map(choice => {
      if (choice.kind !== "spell") return choice;
      const next = { ...choice };
      if (choice.filter.names) next.filter = { ...choice.filter, names: choice.filter.names.filter(name => !names.has(name.toLowerCase())) };
      if (choice.startsAs && names.has(choice.startsAs.name.toLowerCase())) delete next.startsAs;
      return next;
    }),
  };
}
