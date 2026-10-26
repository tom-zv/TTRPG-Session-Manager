import {
  useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject,
} from "react";
import { PC_CATALOG_KINDS, type PcCatalogEdition, type PcCatalogKind, type PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { OptionPicker } from "./OptionAuthoringForm.js";
import { OptionPreview, PARENT_FILTER_KINDS, type PcOptionFilter } from "./OptionLibrary.js";
import { formatOptionMeta, sanitizeQueryForKind, visibleFiltersForKind } from "./optionKindConfig.js";
import fields from "./FeaturesTab.module.css";
import styles from "./PcOptionPicker.module.css";

type PcOptionPickerProps = {
  isOpen: boolean;
  title: string;
  filter: PcOptionFilter;
  /** `inline` draws the picker in place (the Build view's workspace), with focus in its search field. */
  presentation?: "anchored" | "modal" | "inline";
  anchorRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Receives the loaded option. The caller closes the picker after applying the selection. */
  onPick: (option: PcCatalogOptionDetail) => void;
  onClose: () => void;
  pickLabel?: string;
  /** Offers the typed name as a custom entry, for a player without a fitting option. */
  onCustom?: (name: string) => void;
};

const PAGE_SIZE = 25;
const EDITIONS = ["All", "2024", "2014"] as const;

function anchorStyle(anchor: DOMRect): CSSProperties {
  const margin = 8;
  const gap = 6;
  const below = window.innerHeight - anchor.bottom - gap - margin;
  const above = anchor.top - gap - margin;
  const opensAbove = below < 400 && above > below;
  const width = Math.min(560, window.innerWidth - margin * 2);
  return {
    left: Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin)),
    ...(opensAbove ? { bottom: Math.max(margin, window.innerHeight - anchor.top + gap) } : { top: Math.max(margin, anchor.bottom + gap) }),
    width,
    maxHeight: Math.max(0, opensAbove ? above : below),
  };
}

export function PcOptionPicker(props: PcOptionPickerProps) {
  const { isOpen, anchorRef, presentation = anchorRef ? "anchored" : "modal" } = props;
  if (presentation === "inline") return isOpen ? <InlinePicker {...props} /> : null;
  return <FloatingPicker {...props} presentation={presentation} />;
}

/** The picker in place: a titled region that takes focus in its search field; Escape or Close leaves it. */
function InlinePicker({ title, filter, onPick, onClose, pickLabel = "Select", onCustom }: PcOptionPickerProps) {
  const catalog = usePcCatalogAdapter();
  const searchRef = useRef<HTMLInputElement>(null);
  const regionRef = useRef<HTMLElement>(null);
  const titleId = useId();
  useEffect(() => {
    searchRef.current?.focus();
  }, []);
  useEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing) return;
      // In place the picker sits inside the stop's form: Enter in one of its fields must not submit it.
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    region.addEventListener("keydown", onKeyDown);
    return () => region.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <section ref={regionRef} className={styles.inline} aria-labelledby={titleId}>
      <div className={styles.inlineHead}>
        <h4 id={titleId} className={styles.inlineTitle}>{title}</h4>
        <Button size="sm" variant="ghost" aria-label={`Close ${title.toLowerCase()}`} onClick={onClose}>Close</Button>
      </div>
      {catalog ? (
        <PickerContent
          key={`${filter.kind ?? ""}-${filter.parentId ?? ""}`}
          catalog={catalog}
          filter={filter}
          searchRef={searchRef}
          onPick={onPick}
          pickLabel={pickLabel}
          onCustom={onCustom}
        />
      ) : <p role="status">Option lookup is not available here.</p>}
    </section>
  );
}

function FloatingPicker({
  isOpen, title, filter, anchorRef, presentation,
  returnFocusRef, onPick, onClose, pickLabel = "Select", onCustom,
}: PcOptionPickerProps) {
  const catalog = usePcCatalogAdapter();
  const searchRef = useRef<HTMLInputElement>(null);
  const [placement, setPlacement] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!isOpen || presentation !== "anchored") return;
    const anchor = anchorRef?.current;
    const place = () => setPlacement(anchor ? anchorStyle(anchor.getBoundingClientRect()) : undefined);
    place();
    if (!anchor) return;
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [isOpen, presentation, anchorRef]);

  const anchored = presentation === "anchored" && placement !== undefined;
  return (
    <Dialog
      isOpen={isOpen}
      title={title}
      onClose={onClose}
      className={anchored ? `${styles.dialog} ${styles.anchored}` : styles.dialog}
      style={anchored ? placement : undefined}
      initialFocusRef={searchRef}
      returnFocusRef={returnFocusRef ?? anchorRef}
    >
      {isOpen && (catalog ? (
        <PickerContent
          key={`${filter.kind ?? ""}-${filter.parentId ?? ""}`}
          catalog={catalog}
          filter={filter}
          searchRef={searchRef}
          onPick={onPick}
          pickLabel={pickLabel}
          onCustom={onCustom}
        />
      ) : <p role="status">Option lookup is not available here.</p>)}
    </Dialog>
  );
}

function PickerContent({ catalog, filter, searchRef, onPick, pickLabel, onCustom }: {
  catalog: PcCatalogAdapter;
  filter: PcOptionFilter;
  searchRef: RefObject<HTMLInputElement | null>;
  onPick: PcOptionPickerProps["onPick"];
  pickLabel: string;
  onCustom?: PcOptionPickerProps["onCustom"];
}) {
  const id = useId();
  const listId = `${id}-results`;
  const [q, setQ] = useState("");
  const [edition, setEdition] = useState<PcCatalogEdition>();
  const [kind, setKind] = useState<PcCatalogKind | "">("");
  const [source, setSource] = useState("");
  const [level, setLevel] = useState("");
  const [family, setFamily] = useState("");
  const [parent, setParent] = useState<PcCatalogOptionDetail["parent"]>();
  const [offset, setOffset] = useState(0);
  const [activeId, setActiveId] = useState<number | null>(null);
  const pendingPick = useRef<number | null>(null);
  const activeKind = filter.kind ?? (kind || undefined);
  const visibleFilters = visibleFiltersForKind(activeKind);
  const query = sanitizeQueryForKind({
    q: q.trim() || undefined,
    kind: activeKind,
    edition: filter.edition ?? edition,
    source: filter.source ?? (source.trim() || undefined),
    level: filter.level ?? (level ? Number(level) : undefined),
    family: filter.family ?? (family.trim() || undefined),
    parentId: filter.parentId ?? parent?.id,
    limit: PAGE_SIZE,
    offset,
  });
  if (filter.parentId !== undefined && (activeKind === "subclass" || activeKind === "lineage")) {
    query.parentId = filter.parentId;
  }
  const page = catalog.useSearch(query);
  const rows = page.status === "ready" ? page.data?.rows ?? [] : [];
  const activeIndex = rows.findIndex(row => row.id === activeId);
  const active = rows[activeIndex];
  const detail = catalog.useDetail(active?.id ?? null);
  const selected = detail.status === "ready" && detail.data?.id === active?.id ? detail.data : undefined;
  const rowId = active ? `${listId}-${active.id}` : undefined;

  useEffect(() => {
    if (rowId) document.getElementById(rowId)?.scrollIntoView({ block: "nearest" });
  }, [rowId]);

  useEffect(() => {
    if (selected && pendingPick.current === selected.id) {
      pendingPick.current = null;
      onPick(selected);
    } else if (detail.status !== "loading") {
      pendingPick.current = null;
    }
  }, [detail.status, selected, onPick]);

  const highlight = (optionId: number | null) => {
    pendingPick.current = null;
    setActiveId(optionId);
  };
  const moveToPage = (nextOffset: number) => {
    highlight(null);
    setOffset(nextOffset);
  };
  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    moveToPage(0);
  };
  const changeKind = (next: PcCatalogKind | "") => {
    const filters = visibleFiltersForKind(next);
    if (!filters.includes("parentId")) setParent(undefined);
    if (!filters.includes("level")) setLevel("");
    if (!filters.includes("family")) setFamily("");
    resetPage(setKind)(next);
  };
  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!rows.length) return;
      event.preventDefault();
      const index = event.key === "ArrowDown"
        ? Math.min(activeIndex + 1, rows.length - 1)
        : activeIndex < 0 ? rows.length - 1 : Math.max(activeIndex - 1, 0);
      highlight(rows[index].id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (selected) onPick(selected);
      else if (active && detail.status === "loading") pendingPick.current = active.id;
    }
  };

  return (
    <div className={styles.picker}>
      <div className={fields.field}>
        <label htmlFor={`${id}-search`}>Search options</label>
        <input
          id={`${id}-search`}
          ref={searchRef}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls={rows.length > 0 ? listId : undefined}
          aria-activedescendant={rowId}
          autoComplete="off"
          value={q}
          maxLength={128}
          onChange={event => resetPage(setQ)(event.target.value)}
          onKeyDown={handleSearchKey}
        />
      </div>
      {onCustom && (
        <div className={styles.custom}>
          <Button size="sm" disabled={!q.trim()} onClick={() => onCustom(q.trim())}>
            {q.trim() ? `Custom: “${q.trim()}”` : "Custom…"}
          </Button>
          {!q.trim() && <span className={fields.muted}>Type a name to use one that is not listed.</span>}
        </div>
      )}
      <div className={fields.libraryFilters}>
        {filter.kind === undefined && (
          <div className={fields.field}>
            <label htmlFor={`${id}-kind`}>Kind</label>
            <select id={`${id}-kind`} value={kind} onChange={event => changeKind(event.target.value as PcCatalogKind | "")}>
              <option value="">Any kind</option>
              {PC_CATALOG_KINDS.map(entry => <option key={entry} value={entry}>{CATALOG_KIND_LABELS[entry]}</option>)}
            </select>
          </div>
        )}
        <div className={styles.edition}>
          <span id={`${id}-edition`}>Edition</span>
          <div role="group" aria-labelledby={`${id}-edition`} className={styles.segmented}>
            {EDITIONS.map(label => {
              const option = label === "All" ? undefined : label;
              return (
                <button key={label} type="button" className={styles.segment} aria-pressed={query.edition === option}
                  disabled={filter.edition !== undefined} onClick={() => resetPage(setEdition)(option)}>{label}</button>
              );
            })}
          </div>
        </div>
        <div className={fields.field}>
          <label htmlFor={`${id}-source`}>Source</label>
          <input id={`${id}-source`} value={filter.source ?? source}
            readOnly={filter.source !== undefined} onChange={event => resetPage(setSource)(event.target.value)} />
        </div>
        {visibleFilters.includes("level") && filter.level === undefined && (
          <div className={fields.field}>
            <label htmlFor={`${id}-level`}>Level</label>
            <select id={`${id}-level`} value={level} onChange={event => resetPage(setLevel)(event.target.value)}>
              <option value="">Any level</option>
              {Array.from({ length: 20 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
            </select>
          </div>
        )}
        {visibleFilters.includes("family") && filter.family === undefined && (
          <div className={fields.field}>
            <label htmlFor={`${id}-family`}>Option family</label>
            <input id={`${id}-family`} value={family} onChange={event => resetPage(setFamily)(event.target.value)} />
          </div>
        )}
        {visibleFilters.includes("parentId") && filter.parentId === undefined && (
          <div className={fields.parentFilter}>
            <OptionPicker key={activeKind} label="Parent" kinds={PARENT_FILTER_KINDS} value={parent} onChange={resetPage(setParent)} />
          </div>
        )}
      </div>
      <div className={styles.results}>
        <div className={styles.matches}>
          {page.status === "loading" && <p role="status">Loading options…</p>}
          {page.status === "error" && (
            <div role="alert">
              <p>{page.error ?? "Could not load options."}</p>
              <Button size="sm" onClick={page.retry}>Retry</Button>
            </div>
          )}
          {page.status === "ready" && rows.length === 0 && <p role="status">No options match.</p>}
          {rows.length > 0 && (
            <ul id={listId} role="listbox" aria-label="Options" className={fields.list}>
              {rows.map(row => (
                // Keyboard selection is handled by the search combobox.
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                <li
                  key={row.id}
                  id={`${listId}-${row.id}`}
                  role="option"
                  aria-selected={row.id === activeId}
                  className={`${fields.row} ${styles.result}`}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => { highlight(row.id); searchRef.current?.focus({ preventScroll: true }); }}
                >
                  <span className={fields.rowName}>{row.name}</span>{" "}
                  <span className={fields.muted}>{formatOptionMeta(row, activeKind)}</span>
                </li>
              ))}
            </ul>
          )}
          {page.status === "ready" && page.data && (offset > 0 || page.data.total > PAGE_SIZE) && (
            <nav aria-label="Option pages" className={fields.pager}>
              <Button size="sm" disabled={offset === 0} onClick={() => moveToPage(offset - PAGE_SIZE)}>Previous</Button>
              <Button size="sm" disabled={offset + PAGE_SIZE >= page.data.total} onClick={() => moveToPage(offset + PAGE_SIZE)}>Next</Button>
            </nav>
          )}
        </div>
        {active && (
          <div className={styles.preview} role="region" aria-label="Option preview">
            {selected ? (
              <>
                <OptionPreview detail={selected} fixedKind={activeKind} />
                <Button variant="primary" size="sm" onClick={() => onPick(selected)}>{pickLabel} {selected.name}</Button>
              </>
            ) : detail.status === "loading" ? <p role="status">Loading option…</p> : (
              <div role="alert">
                <p>{detail.error ?? "This option is not available."}</p>
                <Button size="sm" onClick={detail.retry}>Retry</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
