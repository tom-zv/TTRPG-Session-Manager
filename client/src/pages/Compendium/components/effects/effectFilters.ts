import type { EffectRow, EffectTracking } from "shared/DTO/effects/library.js";

export const TRACKING_FILTERS = ["Concentration", "Conditions", "Saving throws", "Timed", "Manual"] as const;

export type EffectFilterState = {
  search: string;
  category: string;
  tracking: typeof TRACKING_FILTERS[number] | "";
  condition: string;
  origin: EffectRow["origin"] | "";
};
export type EffectSort = "name" | "category";

export const EMPTY_EFFECT_FILTERS: EffectFilterState = { search: "", category: "", tracking: "", condition: "", origin: "" };

/** Without a search or a filter the list is the viewer's characters. */
export const isSearching = (filters: EffectFilterState) => activeEffectFilters(filters) > 0 || filters.search.trim() !== "";

export const activeEffectFilters = ({ category, tracking, condition, origin }: EffectFilterState) =>
  [category, tracking, condition, origin].filter(Boolean).length;

function tracks(tracked: EffectTracking, { tracking, condition }: EffectFilterState, search: string) {
  const kind = !tracking || (tracking === "Concentration" && tracked.concentration)
    || (tracking === "Conditions" && tracked.conditions)
    || (tracking === "Saving throws" && tracked.saves)
    || (tracked.timed ? "Timed" : "Manual") === tracking;
  return kind && (!condition || tracked.conditions?.includes(condition))
    && (!search || tracked.conditions?.some(name => name.includes(search)));
}

/** An effect passes when its base rules do, or when one of its variants does. */
export function filterEffects(rows: readonly EffectRow[], filters: EffectFilterState): EffectRow[] {
  const query = filters.search.trim().toLowerCase();
  return rows.filter(row => {
    if ((filters.origin && row.origin !== filters.origin) || (filters.category && row.category !== filters.category)) return false;
    const term = [row.name, row.category].some(value => value?.toLowerCase().includes(query)) ? "" : query;
    return tracks(row, filters, term) || row.variants?.some(variant =>
      tracks(variant, filters, variant.name.toLowerCase().includes(term) ? "" : term));
  });
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export const sortEffects = (rows: readonly EffectRow[], sort: EffectSort) => [...rows].sort((a, b) =>
  (sort === "category" ? collator.compare(a.category ?? "\uffff", b.category ?? "\uffff") : 0) || collator.compare(a.name, b.name) || a.id - b.id);

const distinct = (values: (string | undefined)[]) => [...new Set(values.filter(value => value !== undefined))].sort(collator.compare);

export const collectEffectOptions = (rows: readonly EffectRow[]) => ({
  categories: distinct(rows.map(row => row.category)),
  conditions: distinct(rows.flatMap(row => [row, ...row.variants ?? []].flatMap(tracked => tracked.conditions ?? []))),
});
