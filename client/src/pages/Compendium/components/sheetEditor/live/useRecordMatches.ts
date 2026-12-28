import { useContext, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import type { ItemSummary } from "shared/domain/dnd5e/item.js";
import { fitsReferenceTag } from "shared/domain/dnd5e/richText.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { builtInTerms, termsOfKind } from "../../../api/query/libraryVocabulary.js";
import { itemBatches, itemBatchQuery, itemRefKey } from "../../../api/query/useItemQueries.js";
import { useVocabulary } from "../../../api/query/useLibrary.js";
import { usePcCatalogList } from "../../../api/query/usePcCatalog.js";
import { useDebouncedValue } from "../../../../../hooks/useDebouncedValue.js";
import { ReferenceVisit } from "../../../hooks/ReferenceVisit.js";
import { useCreatureList } from "../../../hooks/useCreatureResolver.js";
import { useItemMatches } from "../../items/useItemMatches.js";

/** Wait this long after typing before searching the server, like the Items browser. */
const SEARCH_DELAY_MS = 250;

/**
 * A record a tag can name. `shared`: another record has the same name, source and kind, so a tag
 * would mean neither of them and the menu must not write one.
 */
export type RecordMatch<T> = { record: T; shared: boolean };

type RecordMatches<T> = { matches: RecordMatch<T>[]; status: "searching" | "failed" | "ready" };

/** Names that start with the query, then those that contain it; one entry for records a tag cannot tell apart. */
function rank<T extends { name: string }>(records: readonly T[], query: string, limit: number, key: (record: T) => string): RecordMatch<T>[] {
  const wanted = query.toLowerCase();
  const groups = new Map<string, RecordMatch<T>>();
  for (const record of records) {
    if (!record.name.toLowerCase().includes(wanted) || !fitsReferenceTag(key(record).replaceAll("\n", ""))) continue;
    const group = groups.get(key(record).toLowerCase());
    if (group) group.shared = true;
    else groups.set(key(record).toLowerCase(), { record, shared: false });
  }
  const starts = (match: RecordMatch<T>) => match.record.name.toLowerCase().startsWith(wanted);
  const matches = [...groups.values()];
  return [...matches.filter(starts), ...matches.filter(match => !starts(match))].slice(0, limit);
}

/** Options in the viewer's scope by name, searched once typing pauses. An empty query searches nothing. */
export function useOptionMatches(viewer: ItemViewer | undefined, text: string, limit: number): RecordMatches<PcCatalogOptionSummary> {
  const typed = text.trim().slice(0, PC_CATALOG_LIMITS.query);
  const query = useDebouncedValue(typed, SEARCH_DELAY_MS);
  const list = usePcCatalogList(viewer ?? null, { q: query, match: "name", limit: PC_CATALOG_LIMITS.pageSize }, query !== "");
  const matches = useMemo(
    () => rank(list.data?.rows ?? [], typed, limit, option => `${option.name}\n${option.source}\n${option.kind}`),
    [list.data, typed, limit],
  );
  if (typed !== query || list.isPending) return { matches: [], status: "searching" };
  return { matches, status: list.isError ? "failed" : "ready" };
}

/**
 * Items in the viewer's scope by name or alias, one entry per name and source. The search reads one
 * page, so whether a tag names one item is asked of the lookup that will read the tag: a record is
 * `shared` unless its tag resolves to that record.
 */
export function useItemTagMatches(viewer: ItemViewer | undefined, text: string, limit: number): RecordMatches<ItemSummary> {
  const visit = useContext(ReferenceVisit);
  const search = useItemMatches(viewer, text);
  const byTag = new Map<string, ItemSummary>();
  for (const item of search.pending ? [] : search.items) {
    if (fitsReferenceTag(item.name + item.source) && !byTag.has(itemRefKey(item))) byTag.set(itemRefKey(item), item);
  }
  const records = [...byTag.values()].slice(0, limit);
  const batch = itemBatches(records).at(0) ?? { keys: [], refs: [] };
  const lookup = useQuery({
    ...itemBatchQuery(viewer ?? { userId: 0, isGm: false, campaignId: null }, visit, batch),
    enabled: viewer !== undefined && batch.keys.length > 0,
  });

  if (search.results.isError || lookup.isError) return { matches: [], status: "failed" };
  if (search.pending || (batch.keys.length > 0 && !lookup.data)) return { matches: [], status: "searching" };
  return {
    matches: records.map(record => ({
      record,
      shared: lookup.data?.results[batch.keys.indexOf(itemRefKey(record))]?.item?.id !== record.id,
    })),
    status: "ready",
  };
}

/** Creatures in the viewer's scope by name; player characters are not link targets. */
export function useCreatureMatches(text: string, limit: number) {
  const query = text.trim();
  const { creatures, isError } = useCreatureList(query !== "");
  const matches = useMemo(
    () => (query ? rank(creatures ?? [], query, limit, creature => `${creature.name}\n${creature.source}`) : []),
    [creatures, query, limit],
  );
  return { matches, status: creatures ? "ready" as const : isError ? "failed" as const : "searching" as const };
}

/** The conditions a name or code matches; with no query, the first ones. */
export function useConditionMatches(text: string, limit: number, enabled: boolean) {
  const { data } = useVocabulary(enabled);
  const wanted = text.trim().toLowerCase();
  return (data ? termsOfKind(data, "condition") : builtInTerms("condition"))
    .filter(term => [term.code, term.label].some(name => name.toLowerCase().includes(wanted)) && fitsReferenceTag(term.code + term.label))
    .slice(0, limit);
}
