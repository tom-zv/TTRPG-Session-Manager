import React, { useState } from "react";
import { FiChevronDown } from "react-icons/fi";
import { ITEM_LIST_LIMITS, type ItemCategory, type ItemFacets, type ItemKind, type ItemOrigin, type ItemRarity } from "shared/domain/dnd5e/item.js";
import { OriginFilter } from "../provenance/OriginFilter.js";
import { BrowserToolbar, resultCountLabel } from "../browser/BrowserToolbar.js";
import { CategoryPicker } from "./CategoryPicker.js";
import { KIND_LABELS } from "./itemFormat.js";
import { capitalize } from "src/utils/text.js";
import styles from "../browser/Browser.module.css";

export type ItemFilterState = {
  search: string;
  kind: ItemKind | "";
  category: ItemCategory | "";
  rarity: ItemRarity | "";
  source: string;
  origin: ItemOrigin | "";
  attunement: boolean;
  /** Also list generated specifics while browsing; a search lists them anyway. */
  specifics: boolean;
};

export const EMPTY_ITEM_FILTERS: ItemFilterState = {
  search: "",
  kind: "",
  category: "",
  rarity: "",
  source: "",
  origin: "",
  attunement: false,
  specifics: false,
};

type ItemFiltersProps = {
  filters: ItemFilterState;
  onChange: (filters: ItemFilterState) => void;
  /** The server's choices for this viewer and search; a chosen value stays listed. */
  facets?: ItemFacets;
  searchRef: React.Ref<HTMLInputElement>;
  /** Items matching the filters; none until the list has answered, which shows no count. */
  total?: number;
  actions?: React.ReactNode;
};

const withCurrent = <Value extends string>(values: readonly Value[] | undefined, current: Value | "") =>
  current && !(values ?? []).includes(current) ? [...(values ?? []), current] : [...(values ?? [])];

export const ItemFilters: React.FC<ItemFiltersProps> = ({ filters, onChange, facets, searchRef, total, actions }) => {
  const update = (patch: Partial<ItemFilterState>) => onChange({ ...filters, ...patch });
  const activeCount = [
    filters.kind, filters.category, filters.rarity, filters.source, filters.origin, filters.attunement, filters.specifics,
  ].filter(Boolean).length;
  const hasFilters = activeCount > 0 || filters.search.trim() !== "";
  // Kind, source and origin are rarely needed, so they wait behind "More"; open while one is set.
  const moreCount = [filters.kind, filters.source, filters.origin].filter(Boolean).length;
  const [moreOpen, setMoreOpen] = useState(moreCount > 0);

  return (
    <BrowserToolbar
      label="Filter items"
      search={{
        value: filters.search,
        onChange: search => update({ search: search.slice(0, ITEM_LIST_LIMITS.query) }),
        maxLength: ITEM_LIST_LIMITS.query,
        placeholder: "Search items",
        label: "Search items by name",
      }}
      searchInputRef={searchRef}
      activeCount={activeCount}
      resultLabel={resultCountLabel({ one: "item", other: "items" }, total)}
      onClear={hasFilters ? () => onChange(EMPTY_ITEM_FILTERS) : undefined}
      actions={actions}
    >
      <div className={styles.filterRow}>
        <CategoryPicker value={filters.category} available={facets?.categories} onChange={category => update({ category })} />
        <select
          className={styles.select}
          aria-label="Rarity"
          value={filters.rarity}
          onChange={event => update({ rarity: event.target.value as ItemRarity | "" })}
        >
          <option value="">Any rarity</option>
          {withCurrent(facets?.rarities, filters.rarity).map(rarity => <option key={rarity} value={rarity}>{capitalize(rarity)}</option>)}
        </select>
        <label className={styles.toggle}>
          <input type="checkbox" checked={filters.attunement} onChange={event => update({ attunement: event.target.checked })} />
          Requires attunement
        </label>
        <label className={styles.toggle}>
          <input type="checkbox" checked={filters.specifics} onChange={event => update({ specifics: event.target.checked })} />
          Show specific variants
        </label>
        <button
          type="button"
          className={styles.moreToggle}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(open => !open)}
        >
          More filters
          {moreCount > 0 && (
            <span className={styles.trayCount}>
              {moreCount}
              <span className="visually-hidden"> active</span>
            </span>
          )}
          <FiChevronDown className={styles.moreChevron} aria-hidden="true" />
        </button>
      </div>
      {moreOpen && (
        <div className={styles.filterRow}>
          <select className={styles.select} aria-label="Kind" value={filters.kind} onChange={event => update({ kind: event.target.value as ItemKind | "" })}>
            <option value="">Any kind</option>
            {withCurrent(facets?.kinds, filters.kind).map(kind => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
          </select>
          <OriginFilter
            origin={filters.origin}
            onOriginChange={origin => update({ origin })}
            source={filters.source}
            onSourceChange={source => update({ source })}
            sources={facets?.sources ?? []}
          />
        </div>
      )}
    </BrowserToolbar>
  );
};
