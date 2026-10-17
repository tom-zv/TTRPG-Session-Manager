import React from "react";
import {
  EMPTY_ENTITY_FILTERS,
  ENTITY_SORTS,
  ENTITY_VIEWS,
  hasActiveEntityFilters,
  type EntityFilterOptions,
  type EntityFilterState,
  type EntitySort,
} from "./entityFilters.js";
import { MdStar, MdStarBorder } from "react-icons/md";
import { BrowserToolbar } from "../browser/BrowserToolbar.js";
import { SortSelect } from "../browser/SortSelect.js";
import { OriginFilter } from "../provenance/OriginFilter.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Entities.module.css";
import { capitalize } from "src/utils/text.js";

type EntityFiltersProps = {
  filters: EntityFilterState;
  onChange: (filters: EntityFilterState) => void;
  sort: EntitySort;
  onSortChange: (sort: EntitySort) => void;
  options: EntityFilterOptions;
  resultCount: number;
  /** Rows in the loaded list; none while it loads or has failed, which shows no count. */
  total?: number;
  /** Extra controls at the end of the result bar. */
  actions?: React.ReactNode;
};


export const EntityFilters: React.FC<EntityFiltersProps> = ({
  filters,
  onChange,
  sort,
  onSortChange,
  options,
  resultCount,
  total,
  actions,
}) => {
  const update = (patch: Partial<EntityFilterState>) => onChange({ ...filters, ...patch });
  // Featured NPCs is a narrowing of the NPCs view, offered while that view is chosen.
  const npcView = filters.view === "npcs" || filters.view === "featured";
  const featured = filters.view === "featured";

  const activeCount = [
    filters.view !== EMPTY_ENTITY_FILTERS.view,
    filters.creatureType !== "",
    filters.size !== "",
    filters.crMin !== "" || filters.crMax !== "",
    filters.origin !== "",
    filters.source !== "",
  ].filter(Boolean).length;

  return (
    <BrowserToolbar
      label="Filter entities"
      search={{
        value: filters.search,
        onChange: search => update({ search }),
        placeholder: "Search entities",
        label: "Search entities by name",
      }}
      sort={
        <SortSelect label="Sort entities" value={sort} options={ENTITY_SORTS} onChange={onSortChange} />
      }
      activeCount={activeCount}
      resultLabel={total === undefined ? "" : resultCount === total ? `${total} entities` : `${resultCount} of ${total} entities`}
      onClear={hasActiveEntityFilters(filters) ? () => onChange(EMPTY_ENTITY_FILTERS) : undefined}
      actions={actions}
    >
      <div className={browserStyles.filterRow}>
        <div className={browserStyles.segmented} role="group" aria-label="Entity views">
          {ENTITY_VIEWS.map(view => {
            const active = view.value === "npcs" ? npcView : filters.view === view.value;
            return (
              <button
                key={view.value}
                type="button"
                className={`${browserStyles.segment} ${active ? browserStyles.segmentActive : ""}`}
                aria-pressed={active}
                onClick={() => update({ view: view.value })}
              >
                {view.label}
              </button>
            );
          })}
        </div>
        {npcView && (
          <button
            type="button"
            className={`${browserStyles.chip} ${styles.featuredToggle} ${featured ? browserStyles.chipActive : ""}`}
            aria-pressed={featured}
            onClick={() => update({ view: featured ? "npcs" : "featured" })}
          >
            {featured ? <MdStar aria-hidden="true" /> : <MdStarBorder aria-hidden="true" />}
            Featured only
          </button>
        )}
      </div>

      <div className={browserStyles.filterRow}>
        <select
          className={browserStyles.select}
          aria-label="Creature type"
          value={filters.creatureType}
          onChange={event => update({ creatureType: event.target.value })}
        >
          <option value="">Any type</option>
          {options.creatureTypes.map(type => <option key={type} value={type}>{capitalize(type)}</option>)}
        </select>
        <select
          className={browserStyles.select}
          aria-label="Size"
          value={filters.size}
          onChange={event => update({ size: options.sizes.find(size => size === event.target.value) ?? "" })}
        >
          <option value="">Any size</option>
          {options.sizes.map(size => <option key={size} value={size}>{capitalize(size)}</option>)}
        </select>
        <span className={styles.crRange}>
          <select
            className={browserStyles.select}
            aria-label="Minimum CR"
            value={filters.crMin}
            onChange={event => update({ crMin: event.target.value })}
          >
            <option value="">Min CR</option>
            {options.crs.map(cr => <option key={cr} value={cr}>CR {cr}</option>)}
          </select>
          to
          <select
            className={browserStyles.select}
            aria-label="Maximum CR"
            value={filters.crMax}
            onChange={event => update({ crMax: event.target.value })}
          >
            <option value="">Max CR</option>
            {options.crs.map(cr => <option key={cr} value={cr}>CR {cr}</option>)}
          </select>
        </span>
        <OriginFilter
          origin={filters.origin}
          onOriginChange={origin => update({ origin })}
          source={filters.source}
          onSourceChange={source => update({ source })}
          sources={options.sources}
        />
      </div>
    </BrowserToolbar>
  );
};
