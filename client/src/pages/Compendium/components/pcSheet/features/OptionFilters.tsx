import { useState } from "react";
import { FiChevronDown, FiX } from "react-icons/fi";
import type { PcCatalogKind, PcCatalogOptionIdentity, PcCatalogOrigin, PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { termOptions } from "../../../api/query/libraryVocabulary.js";
import { useSources, useVocabulary } from "../../../api/query/useLibrary.js";
import { OriginFilter } from "../../provenance/OriginFilter.js";
import type { PcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { formatOptionMeta, visibleFiltersForKind } from "./optionKindConfig.js";
import browserStyles from "../../browser/Browser.module.css";
import styles from "./OptionFilters.module.css";

export type OptionFilterState = {
  q: string;
  kind: PcCatalogKind | "";
  source: string;
  origin: PcCatalogOrigin | "";
  level: string;
  family: string;
  parent?: PcCatalogOptionIdentity;
};

export const EMPTY_OPTION_FILTERS: OptionFilterState = { q: "", kind: "", source: "", origin: "", level: "", family: "" };

/** Filters a picker fixes; their controls are hidden. */
type FixedFilters = Partial<Pick<PcCatalogQuery, "kind" | "parentId" | "family" | "source" | "level">>;

/**
 * Kind chips in two rows: what a character is built from, then the features those grant. The
 * labels name the result list ("Classes"), not one record.
 */
const KIND_GROUPS: ReadonlyArray<ReadonlyArray<{ kind: PcCatalogKind; label: string }>> = [
  [
    { kind: "class", label: "Classes" },
    { kind: "subclass", label: "Subclasses" },
    { kind: "species", label: "Species" },
    { kind: "lineage", label: "Lineages" },
    { kind: "background", label: "Backgrounds" },
    { kind: "feat", label: "Feats" },
  ],
  [
    { kind: "classFeature", label: "Class features" },
    { kind: "subclassFeature", label: "Subclass features" },
    { kind: "optionalFeature", label: "Optional features" },
  ],
];

/** Options Browse can narrow to the children of (class and species parents, catalog.md). */
export const PARENT_FILTER_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "species"];

/** A feature kind's parent is one kind; anything else may hang off any of them. */
const PARENT_KINDS_OF: Partial<Record<PcCatalogKind, readonly PcCatalogKind[]>> = {
  classFeature: ["class"],
  subclassFeature: ["subclass"],
};

const PARENT_MATCHES = 15;

/** Tray filters in effect, for the Filters toggle's count. */
export function activeOptionFilterCount(filters: OptionFilterState, unassignedOnly: boolean): number {
  return [filters.kind, filters.parent, filters.level, filters.family, filters.origin, filters.source, unassignedOnly].filter(Boolean).length;
}

/** The filters that no longer apply once `kind` is chosen, cleared. */
export function withKind(filters: OptionFilterState, kind: PcCatalogKind | ""): OptionFilterState {
  const visible = visibleFiltersForKind(kind);
  return {
    ...filters,
    kind,
    parent: visible.includes("parentId") ? filters.parent : undefined,
    level: visible.includes("level") ? filters.level : "",
    family: visible.includes("family") ? filters.family : "",
  };
}

const withCurrent = (values: ReadonlyArray<{ value: string; label: string }>, current: string) =>
  current && !values.some(entry => entry.value === current) ? [...values, { value: current, label: current }] : [...values];

/**
 * Options' tray: the kind chips come first, since nearly every visit starts from one; the filters
 * the chosen kind can use (parent, level, family) follow; origin and source wait behind "More".
 */
export function OptionFilters({ catalog, filters, fixed, onChange, unassignedOnly }: {
  catalog: PcCatalogAdapter;
  filters: OptionFilterState;
  fixed: FixedFilters;
  onChange: (filters: OptionFilterState) => void;
  /** Only on a character sheet. */
  unassignedOnly?: { value: boolean; onChange: (value: boolean) => void };
}) {
  useVocabulary(); // family labels follow the GM's vocabulary
  const sources = useSources();
  const activeKind = fixed.kind ?? (filters.kind || undefined);
  const visible = visibleFiltersForKind(activeKind);
  const update = (patch: Partial<OptionFilterState>) => onChange({ ...filters, ...patch });
  const showParent = visible.includes("parentId") && fixed.parentId === undefined;
  const showLevel = visible.includes("level") && fixed.level === undefined;
  const showFamily = visible.includes("family") && fixed.family === undefined;
  const moreCount = [filters.origin, fixed.source === undefined && filters.source].filter(Boolean).length;
  const [moreOpen, setMoreOpen] = useState(moreCount > 0);
  const sourceCodes = (sources.data ?? []).filter(source => source.recordCount !== 0).map(source => source.code);
  const families = withCurrent(
    termOptions("featureFamily").map(({ value, label }) => ({ value, label: label === value ? value : `${label} (${value})` })),
    filters.family,
  );

  return (
    <>
      {fixed.kind === undefined && (
        <div className={styles.kinds} role="group" aria-label="Kind">
          {KIND_GROUPS.map((group, index) => (
            <div key={index} className={browserStyles.chips}>
              {group.map(({ kind, label }) => {
                const active = filters.kind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    className={`${browserStyles.chip} ${active ? browserStyles.chipActive : ""}`}
                    aria-pressed={active}
                    onClick={() => onChange(withKind(filters, active ? "" : kind))}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      <div className={browserStyles.filterRow}>
        {showParent && (
          <ParentFilter
            key={activeKind}
            catalog={catalog}
            kind={activeKind}
            value={filters.parent}
            onChange={parent => update({ parent })}
          />
        )}
        {showLevel && (
          <select className={browserStyles.select} aria-label="Level" value={filters.level} onChange={event => update({ level: event.target.value })}>
            <option value="">Any level</option>
            {Array.from({ length: 20 }, (_, index) => <option key={index + 1} value={index + 1}>Level {index + 1}</option>)}
          </select>
        )}
        {showFamily && (
          <select className={browserStyles.select} aria-label="Option family" value={filters.family} onChange={event => update({ family: event.target.value })}>
            <option value="">Any family</option>
            {families.map(family => <option key={family.value} value={family.value}>{family.label}</option>)}
          </select>
        )}
        {unassignedOnly && (
          <label className={browserStyles.toggle}>
            <input type="checkbox" checked={unassignedOnly.value} onChange={event => unassignedOnly.onChange(event.target.checked)} />
            Unassigned only
          </label>
        )}
        <button
          type="button"
          className={browserStyles.moreToggle}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(open => !open)}
        >
          More filters
          {moreCount > 0 && (
            <span className={browserStyles.trayCount}>
              {moreCount}
              <span className="visually-hidden"> active</span>
            </span>
          )}
          <FiChevronDown className={browserStyles.moreChevron} aria-hidden="true" />
        </button>
      </div>

      {moreOpen && (
        <div className={browserStyles.filterRow}>
          {fixed.source === undefined ? (
            <OriginFilter
              origin={filters.origin}
              onOriginChange={origin => update({ origin })}
              source={filters.source}
              onSourceChange={source => update({ source })}
              sources={sourceCodes}
            />
          ) : (
            <OriginFilter origin={filters.origin} onOriginChange={origin => update({ origin })} />
          )}
        </div>
      )}
    </>
  );
}

/**
 * Narrows the list to one parent's children: a name search over the parent kinds the chosen kind
 * can have, then a chip that clears it. Reads nothing until the field is first focused.
 */
function ParentFilter({ catalog, kind, value, onChange }: {
  catalog: PcCatalogAdapter;
  kind: PcCatalogKind | undefined;
  value: PcCatalogOptionIdentity | undefined;
  onChange: (parent: PcCatalogOptionIdentity | undefined) => void;
}) {
  const [q, setQ] = useState("");
  const [engaged, setEngaged] = useState(false);
  const kinds = (kind && PARENT_KINDS_OF[kind]) || PARENT_FILTER_KINDS;
  const single = kinds.length === 1 ? kinds[0] : undefined;
  const search = (parentKind: PcCatalogKind) => ({
    q: q.trim() || undefined, match: "name" as const, kind: parentKind, limit: PARENT_MATCHES,
  });
  const enabled = (parentKind: PcCatalogKind) => ({ enabled: engaged && !value && kinds.includes(parentKind) });
  // One read per parent kind; the search takes a single kind.
  const classes = catalog.useSearch(search("class"), enabled("class"));
  const subclasses = catalog.useSearch(search("subclass"), enabled("subclass"));
  const species = catalog.useSearch(search("species"), enabled("species"));

  if (value) {
    return (
      <button
        type="button"
        className={`${browserStyles.chip} ${browserStyles.chipActive} ${styles.parentChip}`}
        aria-label={`Clear parent: ${value.name}`}
        title="Clear parent"
        onClick={() => onChange(undefined)}
      >
        <span className={styles.parentLabel}>{CATALOG_KIND_LABELS[value.kind]}</span>
        {value.name}
        <FiX aria-hidden="true" />
      </button>
    );
  }

  const rows = [
    ...(kinds.includes("class") ? classes.data?.rows ?? [] : []),
    ...(kinds.includes("subclass") ? subclasses.data?.rows ?? [] : []),
    ...(kinds.includes("species") ? species.data?.rows ?? [] : []),
  ];
  const placeholder = single ? `Parent ${CATALOG_KIND_LABELS[single].toLowerCase()}…` : "Parent class or species…";
  return (
    <ComboboxInput
      className={styles.parentSearch}
      aria-label="Find parent"
      placeholder={placeholder}
      clearLabel="Clear parent search"
      value={q}
      onChange={setQ}
      onFocus={() => setEngaged(true)}
      // The meta names a subclass's class, so two subclasses with one name differ.
      options={rows.map(row => ({ value: String(row.id), label: [row.name, formatOptionMeta(row, single)].filter(Boolean).join(" · ") }))}
      onPick={id => {
        const row = rows.find(option => String(option.id) === id);
        if (!row) return;
        onChange(row);
        setQ("");
      }}
      onKeyDown={event => {
        if (event.key === "Enter") event.preventDefault();
      }}
    />
  );
}
