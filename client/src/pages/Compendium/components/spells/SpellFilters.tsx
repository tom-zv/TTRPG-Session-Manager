import React from "react";
import type { SpellSchool } from "shared/domain/dnd5e/spell.js";
import { termOptions } from "../../api/query/libraryVocabulary.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import {
  CASTING_FILTER_OPTIONS,
  EMPTY_SPELL_FILTERS,
  SPELL_LEVELS,
  hasActiveSpellFilters,
  type CastingFilter,
  type SpellFilterState,
  type SpellSort,
} from "./spellFilters.js";
import { capitalize } from "src/utils/text.js";
import { BrowserToolbar } from "../browser/BrowserToolbar.js";
import { SortSelect } from "../browser/SortSelect.js";
import { OriginFilter } from "../provenance/OriginFilter.js";
import styles from "../browser/Browser.module.css";

const SPELL_SORTS: ReadonlyArray<{ value: SpellSort; label: string; description: string }> = [
  { value: "name", label: "Name", description: "Name, A to Z" },
  { value: "level", label: "Level", description: "Level, cantrips first" },
];

type SpellFiltersProps = {
  filters: SpellFilterState;
  onChange: (filters: SpellFilterState) => void;
  sort: SpellSort;
  onSortChange: (sort: SpellSort) => void;
  options: { classes: string[]; damageTypes: string[]; saves: string[]; sources: string[] };
  resultCount: number;
  /** Rows in the loaded list; none while it loads or has failed, which shows no count. */
  total?: number;
  /** Extra controls at the end of the result bar, e.g. "New spell". */
  actions?: React.ReactNode;
};

export const SpellFilters: React.FC<SpellFiltersProps> = ({
  filters,
  onChange,
  sort,
  onSortChange,
  options,
  resultCount,
  total,
  actions,
}) => {
  useVocabulary(); // the school list follows the GM's custom schools
  const update = (patch: Partial<SpellFilterState>) => onChange({ ...filters, ...patch });
  const toggleLevel = (level: number) =>
    update({
      levels: filters.levels.includes(level)
        ? filters.levels.filter(existing => existing !== level)
        : [...filters.levels, level],
    });

  const activeCount = [
    filters.levels.length > 0,
    filters.school !== "",
    filters.className !== "",
    filters.casting !== "",
    filters.damageType !== "",
    filters.save !== "",
    filters.concentration,
    filters.ritual,
    filters.origin !== "",
    filters.source !== "",
  ].filter(Boolean).length;

  return (
    <BrowserToolbar
      label="Filter spells"
      search={{
        value: filters.search,
        onChange: search => update({ search }),
        placeholder: "Search spells",
        label: "Search spells by name",
      }}
      sort={
        <SortSelect label="Sort spells" value={sort} options={SPELL_SORTS} onChange={onSortChange} />
      }
      activeCount={activeCount}
      resultLabel={total === undefined ? "" : resultCount === total ? `${total} spells` : `${resultCount} of ${total} spells`}
      onClear={hasActiveSpellFilters(filters) ? () => onChange(EMPTY_SPELL_FILTERS) : undefined}
      actions={actions}
    >
      <div className={styles.chips} role="group" aria-label="Spell levels">
        {SPELL_LEVELS.map(level => {
          const active = filters.levels.includes(level);
          return (
            <button
              key={level}
              type="button"
              className={`${styles.chip} ${active ? styles.chipActive : ""}`}
              aria-pressed={active}
              onClick={() => toggleLevel(level)}
              title={level === 0 ? "Cantrips" : `Level ${level}`}
            >
              {level === 0 ? "Cantrip" : level}
            </button>
          );
        })}
      </div>

      <div className={styles.filterRow}>
        <select
          className={styles.select}
          aria-label="School"
          value={filters.school}
          onChange={event => update({ school: event.target.value as SpellSchool | "" })}
        >
          <option value="">Any school</option>
          {termOptions("spellSchool").map(school => <option key={school.value} value={school.value}>{school.label}</option>)}
        </select>
        <select
          className={styles.select}
          aria-label="Class"
          value={filters.className}
          onChange={event => update({ className: event.target.value })}
        >
          <option value="">Any class</option>
          {options.classes.map(className => <option key={className} value={className}>{className}</option>)}
        </select>
        <select
          className={styles.select}
          aria-label="Casting time"
          value={filters.casting}
          onChange={event => update({ casting: event.target.value as CastingFilter })}
        >
          {CASTING_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select
          className={styles.select}
          aria-label="Damage type"
          value={filters.damageType}
          onChange={event => update({ damageType: event.target.value })}
        >
          <option value="">Any damage</option>
          {options.damageTypes.map(type => <option key={type} value={type}>{capitalize(type)}</option>)}
        </select>
        <select
          className={styles.select}
          aria-label="Saving throw"
          value={filters.save}
          onChange={event => update({ save: event.target.value })}
        >
          <option value="">Any save</option>
          {options.saves.map(save => <option key={save} value={save}>{capitalize(save)}</option>)}
        </select>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={filters.concentration}
            onChange={event => update({ concentration: event.target.checked })}
          />
          Concentration
        </label>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={filters.ritual}
            onChange={event => update({ ritual: event.target.checked })}
          />
          Ritual
        </label>
      </div>

      <div className={styles.filterRow}>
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
