import { useId, useRef, useState } from "react";
import type { PcCatalogKind, PcCatalogOptionIdentity, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { Button } from "src/components/Button/Button.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { formatOptionMeta } from "./optionKindConfig.js";
import styles from "./FeaturesTab.module.css";

/** Parent kinds per option kind, as step 04 accepts them. */
export const PARENT_KINDS: Partial<Record<PcCatalogKind, readonly PcCatalogKind[]>> = {
  subclass: ["class"],
  classFeature: ["class", "classFeature"],
  subclassFeature: ["subclass", "subclassFeature"],
  lineage: ["species", "lineage"],
  feat: ["feat"],
};

/** The feature kind a class or subclass lists by level (step 04's progression links). */
export const PROGRESSION_KINDS: Partial<Record<PcCatalogKind, PcCatalogKind>> = { class: "classFeature", subclass: "subclassFeature" };

const PICKER_PAGE = 10;

/** Whether a search row exists in every campaign. GM rows carry their placement; imported rows are global. */
export const isGlobalRow = (row: PcCatalogOptionSummary) => (row.placement?.campaignId ?? null) === null;

/**
 * Chooses one visible catalog option of the given kinds by name, through the catalog seam. Used for
 * a parent, a progression feature and the Browse parent filter. `globalOnly` limits the matches to
 * options in every campaign, the only links a global option can keep (step 04 checks the destination's
 * scope); the search runs in the viewing scope, so the matches are filtered here. "Show more" raises
 * the limit up to the API's page size, then moves on by offset so later matches stay reachable.
 */
export function OptionPicker({ label, kinds, value, onChange, globalOnly = false }: {
  label: string; kinds: readonly PcCatalogKind[]; value: PcCatalogOptionIdentity | undefined;
  onChange: (option: PcCatalogOptionSummary | undefined) => void;
  globalOnly?: boolean;
}) {
  const catalog = usePcCatalogAdapter();
  const [kind, setKind] = useState<PcCatalogKind>(kinds[0]);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PICKER_PAGE);
  const [offset, setOffset] = useState(0);
  const reset = () => { setLimit(PICKER_PAGE); setOffset(0); };
  const ids = { kind: useId(), search: useId() };
  const searchKind = kinds.includes(kind) ? kind : kinds[0];
  const page = catalog?.useSearch({ q: q.trim() || undefined, kind: searchKind, limit, offset }, { enabled: !!catalog && !value });
  const inputRef = useRef<HTMLInputElement>(null);
  const rows = page?.status === "ready" ? page.data?.rows.filter(row => !globalOnly || isGlobalRow(row)) ?? [] : [];
  const showMore = () => {
    if (limit < PC_CATALOG_LIMITS.pageSize) setLimit(Math.min(limit + PICKER_PAGE, PC_CATALOG_LIMITS.pageSize));
    else setOffset(offset + limit);
  };

  if (value) {
    return (
      <div className={styles.inlineRow}>
        <span>{label}: <strong>{value.name}</strong> <span className={styles.muted}>({CATALOG_KIND_LABELS[value.kind]})</span></span>
        <Button size="sm" onClick={() => onChange(undefined)}>Clear {label.toLowerCase()}</Button>
      </div>
    );
  }
  if (!page) return null;
  return (
    <div className={styles.pickerField} role="group" aria-label={label}>
      <div className={styles.fieldRow}>
        {kinds.length > 1 && (
          <div className={styles.field}>
            <label htmlFor={ids.kind}>{label} kind</label>
            <select id={ids.kind} value={searchKind} onChange={event => { setKind(event.target.value as PcCatalogKind); reset(); }}>
              {kinds.map(entry => <option key={entry} value={entry}>{CATALOG_KIND_LABELS[entry]}</option>)}
            </select>
          </div>
        )}
        <div className={styles.field}>
          <label htmlFor={ids.search}>Find {label.toLowerCase()}</label>
          <ComboboxInput
            id={ids.search}
            inputRef={inputRef}
            value={q}
            onChange={text => { setQ(text); reset(); }}
            // The meta names a feature's class and level, so rows with one name ("Ability Score Improvement") differ.
            options={rows.map(row => ({ value: String(row.id), label: [row.name, formatOptionMeta(row, searchKind)].filter(Boolean).join(" · ") }))}
            onPick={id => {
              const row = rows.find(option => String(option.id) === id);
              if (!row) return;
              onChange(row);
              setQ("");
              reset();
            }}
            onKeyDown={event => {
              // An unmatched search should never submit the surrounding authoring form.
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </div>
      </div>
      {globalOnly && <p className={styles.muted}>Only options in every campaign can be linked from a global option.</p>}
      {page.status === "error" && <p className={styles.error}>Could not load options. <Button size="sm" onClick={page.retry}>Retry</Button></p>}
      {page.status === "ready" && page.data && (
        <>
          {rows.length === 0 && <p className={styles.muted} role="status">No visible match.</p>}
          <div className={styles.inlineRow}>
            {offset > 0 && <Button size="sm" onClick={() => { setOffset(Math.max(0, offset - limit)); inputRef.current?.click(); inputRef.current?.focus(); }}>Earlier {label.toLowerCase()} matches</Button>}
            {page.data.total > page.data.offset + page.data.rows.length && (
              <Button size="sm" onClick={() => { showMore(); inputRef.current?.click(); inputRef.current?.focus(); }}>Show more {label.toLowerCase()} matches</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
