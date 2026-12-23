import { capitalize } from "src/utils/text.js";
import { BrowserToolbar, resultCountLabel } from "../browser/BrowserToolbar.js";
import { SortSelect } from "../browser/SortSelect.js";
import { OriginFilter } from "../provenance/OriginFilter.js";
import {
  activeEffectFilters, EMPTY_EFFECT_FILTERS, isSearching, TRACKING_FILTERS,
  type collectEffectOptions, type EffectFilterState, type EffectSort,
} from "./effectFilters.js";
import styles from "../browser/Browser.module.css";

const SORTS: readonly { value: EffectSort; label: string; description: string }[] = [
  { value: "name", label: "Name", description: "Name, A to Z" },
  { value: "category", label: "Category", description: "Category, then name" },
];

type Props = {
  filters: EffectFilterState;
  onChange: (filters: EffectFilterState) => void;
  sort: EffectSort;
  onSortChange: (sort: EffectSort) => void;
  options: ReturnType<typeof collectEffectOptions>;
  resultCount: number;
  /** Effects the count is out of; none while the list loads or has failed. */
  total?: number;
  actions?: React.ReactNode;
};

export function EffectFilters({ filters, onChange, sort, onSortChange, options, resultCount, total, actions }: Props) {
  const update = (patch: Partial<EffectFilterState>) => onChange({ ...filters, ...patch });
  const activeCount = activeEffectFilters(filters);
  return (
    <BrowserToolbar
      label="Filter effects"
      search={{
        value: filters.search,
        onChange: search => update({ search }),
        placeholder: "Search all effects",
        label: "Search effects by name, variant or condition",
      }}
      sort={<SortSelect label="Sort effects" value={sort} options={SORTS} onChange={onSortChange} />}
      activeCount={activeCount}
      resultLabel={resultCountLabel({ one: "effect", other: "effects" }, total, resultCount)}
      onClear={isSearching(filters) ? () => onChange(EMPTY_EFFECT_FILTERS) : undefined}
      actions={actions}
    >
      <div className={styles.filterRow}>
        <select className={styles.select} aria-label="Effect category" value={filters.category}
          onChange={event => update({ category: event.target.value })}>
          <option value="">Any category</option>
          {options.categories.map(category => <option key={category}>{category}</option>)}
        </select>
        <select className={styles.select} aria-label="Condition" value={filters.condition}
          onChange={event => update({ condition: event.target.value })}>
          <option value="">Any condition</option>
          {options.conditions.map(name => <option key={name} value={name}>{capitalize(name)}</option>)}
        </select>
        <select className={styles.select} aria-label="Tracking" value={filters.tracking}
          onChange={event => update({ tracking: event.target.value as EffectFilterState["tracking"] })}>
          <option value="">Any tracking</option>
          {TRACKING_FILTERS.map(label => <option key={label}>{label}</option>)}
        </select>
        <OriginFilter origin={filters.origin} onOriginChange={origin => update({ origin })} />
      </div>
    </BrowserToolbar>
  );
}
