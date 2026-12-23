import { memo, type RefObject } from "react";
import { FiSearch, FiSliders } from "react-icons/fi";
import { tacticalRoles } from "shared/domain/encounters/dnd5e/catalog.js";
import { ENTITY_SORTS, ENTITY_VIEWS, type EntityFilterOptions } from "src/pages/Compendium/components/entities/entityFilters.js";
import { OriginFilter } from "src/pages/Compendium/components/provenance/OriginFilter.js";
import { capitalize } from "src/utils/text.js";
import { crText, filterLabels, withoutFilters, type Search } from "./browse.js";
import styles from "./Picker.module.css";

interface Props {
  search: Search;
  setSearch: (search: Search) => void;
  options: EntityFilterOptions;
  open: boolean;
  setOpen: (open: boolean) => void;
  field: RefObject<HTMLInputElement | null>;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

/** The name search with sorting and the Compendium's filters. Set filters stay readable while they are folded away. */
export const PickerSearch = memo(function PickerSearch({ search, setSearch, options, open, setOpen, field, onKeyDown }: Props) {
  const update = (patch: Partial<Search>) => setSearch({ ...search, ...patch });
  const labels = filterLabels(search);
  const npcs = search.view === "npcs" || search.view === "featured";
  // A character has no creature type, challenge or tactical role here.
  const pcs = search.view === "pcs";
  const bound = (patch: Pick<Search, "crMin"> | Pick<Search, "crMax">) => {
    const next = { ...search, ...patch };
    if (next.crMin && next.crMax && options.crs.indexOf(next.crMin) > options.crs.indexOf(next.crMax)) {
      if ("crMin" in patch) next.crMax = next.crMin;
      else next.crMin = next.crMax;
    }
    setSearch(next);
  };
  const summary = labels.join(" · ");
  return <div className={styles.search}>
    <div className={styles.searchBar}>
      <label className={styles.find}>
        <FiSearch aria-hidden="true" />
        <input ref={field} type="search" autoComplete="off" spellCheck={false} placeholder="Search by name" aria-label="Search by name"
          value={search.search} onChange={event => update({ search: event.target.value })} onKeyDown={onKeyDown} />
      </label>
      <select className={styles.sort} aria-label="Sort results" value={search.sort}
        onChange={event => update({ sort: ENTITY_SORTS.find(sort => sort.value === event.target.value)!.value })}>
        {ENTITY_SORTS.map(({ value, label, description }) => <option key={value} value={value} title={description}>{label}</option>)}
      </select>
      <button type="button" className={styles.toggle} aria-keyshortcuts="f" aria-expanded={open} aria-controls="picker-filters" title="Toggle filters (F)"
        onClick={() => setOpen(!open)}>
        <FiSliders aria-hidden="true" /> Filters{labels.length > 0 && <span className={styles.counter} aria-label={`${labels.length} set`}>{labels.length}</span>}
      </button>
    </div>
    <div id="picker-filters" className={styles.filters} hidden={!open}>
      <div className={styles.filterRow}>
        <div className={styles.kinds} role="group" aria-label="Classification">
          {ENTITY_VIEWS.map(({ value, label }) => <button key={value} type="button" aria-pressed={value === "npcs" ? npcs : search.view === value}
            onClick={() => update({ view: value, ...(value === "pcs" && { creatureType: "", size: "", crMin: "", crMax: "", tactic: "" }) })}>{label}</button>)}
        </div>
        {npcs && <label className={styles.featured}><input type="checkbox" checked={search.view === "featured"}
          onChange={event => update({ view: event.target.checked ? "featured" : "npcs" })} />Featured</label>}
        <select className={styles.role} aria-label="Tactical role, primary or secondary" value={search.tactic} disabled={pcs}
          onChange={event => update({ tactic: event.target.value })}>
          <option value="">Any role</option>
          {tacticalRoles.map(role => <option key={role}>{role}</option>)}
        </select>
      </div>
      <div className={styles.filterRow}>
        <select aria-label="Creature type" value={search.creatureType} disabled={pcs} onChange={event => update({ creatureType: event.target.value })}>
          <option value="">Any type</option>
          {options.creatureTypes.map(type => <option key={type} value={type}>{capitalize(type)}</option>)}
        </select>
        <select aria-label="Size" value={search.size} disabled={pcs} onChange={event => update({ size: event.target.value })}>
          <option value="">Any size</option>
          {options.sizes.map(size => <option key={size} value={size}>{capitalize(size)}</option>)}
        </select>
        <select className={styles.rating} aria-label="Minimum CR" value={search.crMin} disabled={pcs} onChange={event => bound({ crMin: event.target.value })}>
          <option value="">Min CR</option>
          {options.crs.map(cr => <option key={cr} value={cr}>CR {crText(cr)}</option>)}
        </select>
        <span className={styles.muted}>to</span>
        <select className={styles.rating} aria-label="Maximum CR" value={search.crMax} disabled={pcs} onChange={event => bound({ crMax: event.target.value })}>
          <option value="">Max CR</option>
          {options.crs.map(cr => <option key={cr} value={cr}>CR {crText(cr)}</option>)}
        </select>
      </div>
      <div className={`${styles.filterRow} ${styles.books}`}>
        <OriginFilter origin={search.origin} onOriginChange={origin => update({ origin })}
          source={search.source} onSourceChange={source => update({ source })} sources={options.sources} />
      </div>
    </div>
    {labels.length > 0 && <div className={styles.activeBar}>
      <span title={summary}>{summary}</span>
      <button type="button" className={styles.link} onClick={() => {
        setSearch(withoutFilters(search));
        field.current?.focus();
      }}>Clear filters</button>
    </div>}
  </div>;
});
