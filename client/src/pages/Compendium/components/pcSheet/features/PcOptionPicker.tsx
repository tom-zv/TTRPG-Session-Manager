import {
  useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject,
} from "react";
import {
  PC_CATALOG_KINDS, type PcCatalogEdition, type PcCatalogKind, type PcCatalogOptionDetail, type PcCatalogOptionIdentity, type PcCatalogOptionSummary,
} from "shared/DTO/pcCatalog/types.js";
import { ENTITY_LIMITS } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { oathChoice } from "shared/domain/encounters/dnd5e/pcPaladin/oath.js";
import { supersededDruidCircle } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { Button } from "src/components/Button/Button.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcCatalogAdapter, type PcCatalogAdapter, type PcEligibilityDraft } from "../catalogAdapter.js";
import { warcraftSubclasses } from "./warcraftSubclasses.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { OptionPicker } from "./OptionAuthoringForm.js";
import { TAKEN_WORDS } from "./choosers/fits.js";
import { OptionPreview, PARENT_FILTER_KINDS, type PcOptionFilter } from "./OptionLibrary.js";
import { formatOptionMeta, sanitizeQueryForKind, visibleFiltersForKind } from "./optionKindConfig.js";
import fields from "./FeaturesTab.module.css";
import styles from "./PcOptionPicker.module.css";

type PcOptionPickerProps = {
  isOpen: boolean;
  title: string;
  filter: PcOptionFilter;
  /** Proposed character for assignment. Omit for ordinary catalog and origin browsing. */
  assignment?: PcEligibilityDraft;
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
  /**
   * More hatches for the quiet "Custom" foot of the list view, drawn after "Custom…". The foot
   * stays in view while the list scrolls; it is not drawn in the detail.
   */
  footer?: ReactNode;
  /** Catalog ids left out of the results (a class the character already has). */
  excludeIds?: ReadonlySet<number>;
  /** Marks options the character falls short of, in words. A marked option can still be picked. */
  prerequisites?: PcPickerPrerequisites;
};

export type PcPickerPrerequisites = {
  paladinLevel?: number;
  /** Alternate printings of an already held class, just like its own excluded ID. */
  exclude?: (row: PcCatalogOptionIdentity) => boolean;
  /** What holds for every result, said once above them. */
  notice?: string;
  /** What this option asks that the character does not meet. */
  unmet: (option: PcCatalogOptionDetail) => string | undefined;
};

const PAGE_SIZE = 25;
const EDITIONS = ["All", "2024", "2014"] as const;
const DEFAULT_EDITION: PcCatalogEdition = "2024";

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
function InlinePicker({ title, filter, onPick, onClose, pickLabel = "Select", onCustom, footer, excludeIds, assignment, prerequisites }: PcOptionPickerProps) {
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
        {/* The decision's panel heading names it; this name labels the region for assistive technology, not as a second heading (P5-U11). */}
        <span id={titleId} className="visually-hidden">{title}</span>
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
          footer={footer}
          excludeIds={excludeIds}
          assignment={assignment}
          prerequisites={prerequisites}
        />
      ) : <p role="status">Option lookup is not available here.</p>}
    </section>
  );
}

function FloatingPicker({
  isOpen, title, filter, anchorRef, presentation,
  returnFocusRef, onPick, onClose, pickLabel = "Select", onCustom, footer, excludeIds, assignment, prerequisites,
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
          footer={footer}
          excludeIds={excludeIds}
          assignment={assignment}
          prerequisites={prerequisites}
        />
      ) : <p role="status">Option lookup is not available here.</p>)}
    </Dialog>
  );
}

/** The GM list includes hidden parents. Only offer descendants once the campaign can see the whole chain. */
function usePickerRows(catalog: PcCatalogAdapter, matches: PcCatalogOptionSummary[]) {
  const [ancestors, setAncestors] = useState<number[]>([]);
  const parents = catalog.canAuthor ? matches.flatMap(row => row.parent ? [row.parent.id] : []) : [];
  const details = catalog.useDetails([...new Set([...parents, ...ancestors])]);
  const needed = new Set<number>();
  let loading = false;
  let failed = false;
  const rows = matches.filter(row => {
    if (!catalog.canAuthor) return true;
    const seen = new Set([row.id]);
    let parent = row.parent;
    while (parent) {
      if (!parents.includes(parent.id)) needed.add(parent.id);
      if (seen.has(parent.id)) return false;
      if (details.failed.has(parent.id)) {
        failed = true;
        return false;
      }
      seen.add(parent.id);
      const detail = details.options.get(parent.id);
      if (!detail) {
        loading = true;
        return false;
      }
      if (detail.placement?.hidden) return false;
      parent = detail.parent;
    }
    return true;
  });
  const next = [...needed].join();
  useEffect(() => {
    if (next !== ancestors.join()) setAncestors(next ? next.split(",").map(Number) : []);
  }, [ancestors, next]);
  return { rows, loading, failed, retry: details.refresh };
}

/**
 * Search, results and the chosen result's detail. The detail sits beside the list when the picker is
 * wide enough (a container query) and replaces it otherwise, with Back. Keyboard, from the search
 * field: arrows move in the list, Enter on a row opens its detail and Enter again picks it, Escape goes
 * back (from a linked option, then from the detail) and only then leaves the picker.
 */
function PickerContent({ catalog, filter, searchRef, onPick, pickLabel, onCustom, footer, excludeIds, assignment, prerequisites }: {
  catalog: PcCatalogAdapter;
  filter: PcOptionFilter;
  searchRef: RefObject<HTMLInputElement | null>;
  onPick: PcOptionPickerProps["onPick"];
  pickLabel: string;
  onCustom?: PcOptionPickerProps["onCustom"];
  footer?: PcOptionPickerProps["footer"];
  assignment?: PcEligibilityDraft;
  excludeIds?: PcOptionPickerProps["excludeIds"];
  prerequisites?: PcPickerPrerequisites;
}) {
  const id = useId();
  const listId = `${id}-results`;
  const [q, setQ] = useState("");
  // The search runs once typing pauses, not on every key.
  const settledQ = useDebouncedValue(q, 200);
  /** "Custom…" pressed with nothing typed: its name is asked for here, in place. */
  const [naming, setNaming] = useState(false);
  const [customName, setCustomName] = useState("");
  // The 2024 rules come first (N16), All one press away; a list under one parent (its subclasses, its lineages) is that parent's own.
  const [edition, setEdition] = useState<PcCatalogEdition | undefined>(filter.parentId === undefined ? DEFAULT_EDITION : undefined);
  const [kind, setKind] = useState<PcCatalogKind | "">("");
  const [source, setSource] = useState("");
  const [level, setLevel] = useState("");
  const [family, setFamily] = useState("");
  const [parent, setParent] = useState<PcCatalogOptionDetail["parent"]>();
  const [offset, setOffset] = useState(0);
  const [activeId, setActiveId] = useState<number | null>(null);
  /** The detail is open: beside the list it is marked so; in place of the list it replaces it. */
  const [open, setOpen] = useState(false);
  /** Options opened from "See also", the last one shown; Back returns along them. */
  const [trail, setTrail] = useState<PcCatalogOptionIdentity[]>([]);
  const pendingPick = useRef<number | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);
  const activeKind = filter.kind ?? (kind || undefined);
  const visibleFilters = visibleFiltersForKind(activeKind);
  const query = sanitizeQueryForKind({
    q: settledQ.trim() || undefined,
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
  const assigning = !!assignment && !!catalog.useEligible && catalog.campaignId !== null;
  const choice = assignment?.choice;
  const eligible = catalog.useEligible?.({
    ...query, ...assignment ?? { classes: [] },
    picks: assignment?.picks?.filter(pick => pick.owner !== choice?.owner || pick.key !== choice.key),
    excludeIds: [...excludeIds ?? []], includeUnmet: !!query.q,
  }, { enabled: assigning });
  const ordinary = catalog.useSearch(query, { enabled: !assigning });
  const page = assigning && eligible ? eligible : ordinary;
  const excluded = (row: PcCatalogOptionIdentity) => excludeIds?.has(row.id) || prerequisites?.exclude?.(row);
  const matches = (page.status === "ready" ? page.data?.rows ?? [] : []).filter(row => !excluded(row)
    && (filter.parentId === undefined || !supersededDruidCircle(row)));
  const { rows: visible, loading, failed, retry } = usePickerRows(catalog, matches);
  const rows = activeKind === "subclass" ? warcraftSubclasses(visible, filter.parentId) : visible;
  // A row's rules come with its detail, read here only where there is something to judge.
  const judged = catalog.useDetails(prerequisites ? rows.map(row => row.id) : []);
  const unmetBy = (option: PcCatalogOptionDetail | undefined) => {
    const missing = option && prerequisites?.unmet(option);
    return missing ? `Prerequisite not met: ${missing}` : undefined;
  };
  const activeIndex = rows.findIndex(row => row.id === activeId);
  const active = rows[activeIndex];
  const linked = trail.at(-1);
  const shownId = linked?.id ?? active?.id ?? null;
  const detail = catalog.useDetail(shownId);
  // References need a fresh verdict of their own, independent of the list's search and filters.
  const check = catalog.useEligible?.({
    ...assignment ?? { classes: [] }, ids: shownId === null ? [] : [shownId], includeUnmet: true,
  }, { enabled: assigning && shownId !== null });
  const available = !assigning || (check?.status === "ready" && check.data?.rows.some(row => row.id === shownId));
  const shown = detail.status === "ready" && detail.data?.id === shownId ? detail.data : undefined;
  // Browsing references stays read-only. Assignment can follow a link within the caller's allowed kind.
  const allowed = !linked || (assigning && (!filter.kind || filter.kind === shown?.kind));
  const oathIssue = allowed ? oathChoice(shown, prerequisites?.paladinLevel) : undefined;
  const selected = shown && allowed && available && !oathIssue && !shown.placement?.hidden && !excluded(shown)
    && (filter.parentId === undefined || !supersededDruidCircle(shown)) ? shown : undefined;
  const rowId = active ? `${listId}-${active.id}` : undefined;

  useEffect(() => {
    if (rowId) document.getElementById(rowId)?.scrollIntoView({ block: "nearest" });
  }, [rowId]);

  useEffect(() => {
    if (open) detailRef.current?.scrollIntoView({ block: "nearest" });
  }, [open, shownId]);

  useEffect(() => {
    if (!focusBack.current) return;
    focusBack.current = false;
    backRef.current?.focus();
  });

  useEffect(() => {
    if (selected && pendingPick.current === selected.id) {
      pendingPick.current = null;
      onPick(selected);
    } else if (detail.status !== "loading") {
      pendingPick.current = null;
    }
  }, [detail.status, selected, onPick]);

  /** Back one step: from a linked option to the one before it, else from the detail to the list. */
  const back = () => {
    pendingPick.current = null;
    if (trail.length > 0) setTrail(trail.slice(0, -1));
    else setOpen(false);
    searchRef.current?.focus({ preventScroll: true });
  };
  // Escape steps back before it reaches the picker's host (the stop's workspace or the dialog), which
  // closes the picker: a listener here runs before theirs.
  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker || (!open && trail.length === 0)) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      back();
    };
    picker.addEventListener("keydown", onKeyDown);
    return () => picker.removeEventListener("keydown", onKeyDown);
  });

  const highlight = (optionId: number | null) => {
    pendingPick.current = null;
    setActiveId(optionId);
    setTrail([]);
  };
  const moveToPage = (nextOffset: number) => {
    highlight(null);
    setOpen(false);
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
  const openReference = (reference: PcCatalogOptionIdentity) => {
    pendingPick.current = null;
    focusBack.current = true;
    setTrail([...trail, reference]);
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
      if (!active) return;
      if (linked && assigning) {
        if (selected) onPick(selected);
      } else if (!open || linked) {
        setTrail([]);
        setOpen(true);
      } else if (selected) onPick(selected);
      else if (!assigning && detail.status === "loading") pendingPick.current = active.id;
    }
  };
  const moreFilters = filter.kind === undefined
    || visibleFilters.includes("level") && filter.level === undefined
    || visibleFilters.includes("family") && filter.family === undefined
    || visibleFilters.includes("parentId") && filter.parentId === undefined;
  const backLabel = linked ? `Back to ${trail.at(-2)?.name ?? active?.name ?? "the option"}` : "Back to results";

  return (
    <div ref={pickerRef} className={styles.picker}>
      <div className={styles.toolbar}>
        <div className={styles.search}>
          <label htmlFor={`${id}-search`} className="visually-hidden">Search options</label>
          <input
            id={`${id}-search`}
            ref={searchRef}
            type="search"
            role="combobox"
            placeholder="Search…"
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
        <span id={`${id}-edition`} className="visually-hidden">Edition</span>
        <div role="group" aria-labelledby={`${id}-edition`} className={styles.segmented}>
          {EDITIONS.map(label => {
            const option = label === "All" ? undefined : label;
            return (
              <button key={label} type="button" className={styles.segment} aria-pressed={query.edition === option}
                disabled={filter.edition !== undefined} onClick={() => resetPage(setEdition)(option)}>{label}</button>
            );
          })}
        </div>
        <label htmlFor={`${id}-source`} className="visually-hidden">Source</label>
        <input id={`${id}-source`} className={styles.source} placeholder="Source" value={filter.source ?? source}
          readOnly={filter.source !== undefined} onChange={event => resetPage(setSource)(event.target.value)} />
      </div>
      {moreFilters && (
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
      )}
      <div className={styles.results} data-open={(open && active !== undefined) || undefined}>
        <div className={styles.matches}>
          {(page.status === "loading" || loading) && <p className={styles.status} role="status">Loading options…</p>}
          {page.status === "error" && (
            <div role="alert">
              <p>{page.error ?? "Could not load options."}</p>
              <Button size="sm" onClick={page.retry}>Retry</Button>
            </div>
          )}
          {failed && (
            <div role="alert">
              <p>Could not load the parent of one or more options.</p>
              <Button size="sm" onClick={retry}>Retry</Button>
            </div>
          )}
          {page.status === "ready" && !failed && !loading && rows.length === 0 && <p className={styles.status} role="status">No options match.</p>}
          {prerequisites?.notice && <p className={styles.unmet}>{prerequisites.notice}</p>}
          {rows.length > 0 && (
            <ul id={listId} role="listbox" aria-label="Options" className={styles.list}>
              {rows.map(row => (
                // Keyboard selection is handled by the search combobox.
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                <li
                  key={row.id}
                  id={`${listId}-${row.id}`}
                  role="option"
                  aria-selected={row.id === activeId}
                  className={styles.result}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => {
                    highlight(row.id);
                    setOpen(true);
                    searchRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <span className={styles.resultName}>{row.name}</span>{" "}
                  <span className={styles.resultMeta}>{[formatOptionMeta(row, activeKind), row.placement?.hidden ? "Hidden from players" : ""].filter(Boolean).join(" · ")}</span>
                  {assigning && eligible?.data?.takenIds?.includes(row.id) && <>{" "}<span className={styles.resultMeta}>{TAKEN_WORDS}</span></>}
                  {assigning && eligible?.data?.unmetIds.includes(row.id) && <span>Prerequisite not met</span>}
                  {unmetBy(judged.options.get(row.id)) && <span className={styles.unmet}>{unmetBy(judged.options.get(row.id))}</span>}
                </li>
              ))}
            </ul>
          )}
          {assigning && eligible?.data?.unmetHidden && (
            <p className={styles.status}>Some options need prerequisites this character does not meet. Search by name to find them.</p>
          )}
          {page.status === "ready" && page.data && (offset > 0 || page.data.total > PAGE_SIZE) && (
            <nav aria-label="Option pages" className={fields.pager}>
              <Button size="sm" disabled={offset === 0} onClick={() => moveToPage(offset - PAGE_SIZE)}>Previous</Button>
              <Button size="sm" disabled={offset + PAGE_SIZE >= page.data.total} onClick={() => moveToPage(offset + PAGE_SIZE)}>Next</Button>
            </nav>
          )}
          {(onCustom || footer) && (
            <section className={styles.customFoot} aria-label="Custom">
              {onCustom && (
                <div className={styles.custom}>
                  {q.trim()
                    ? <Button size="sm" variant="ghost" onClick={() => onCustom(q.trim())}>{`Custom: “${q.trim()}”`}</Button>
                    : (
                      naming ? (
                        // Not a form: the picker sits inside the stop's own form.
                        <div className={styles.customName}>
                          <input
                            autoFocus
                            aria-label="Custom name"
                            value={customName}
                            maxLength={ENTITY_LIMITS.name}
                            autoComplete="off"
                            onChange={event => setCustomName(event.target.value)}
                            onKeyDown={event => {
                              if (event.key !== "Enter") return;
                              event.preventDefault();
                              event.stopPropagation();
                              if (customName.trim()) onCustom(customName.trim());
                            }}
                          />
                          <Button size="sm" variant="secondary" disabled={!customName.trim()} onClick={() => onCustom(customName.trim())}>Use this name</Button>
                        </div>
                      ) : (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setNaming(true)}>Custom…</Button>
                          <span className={styles.status}>Type its name to use your own.</span>
                        </>
                      )
                    )}
                </div>
              )}
              {footer}
            </section>
          )}
        </div>
        {active && (
          <div ref={detailRef} className={styles.preview} role="region" aria-label="Option preview">
            <div className={styles.previewHead}>
              {(open || linked) && (
                <Button ref={backRef} size="sm" variant="ghost" className={linked ? undefined : styles.backToList} onClick={back}>
                  {backLabel}
                </Button>
              )}
              {selected && (
                <Button variant="primary" size="sm" className={styles.select} onClick={() => onPick(selected)}>
                  {pickLabel} {selected.name}
                </Button>
              )}
            </div>
            {linked === undefined && shown?.placement?.hidden && (
              <p className={styles.status} role="note">Hidden from players, so a character cannot take it. Show it to players in the Compendium first.</p>
            )}
            {assigning && check?.status === "error" && (
              <div role="alert">Could not check this option. <Button size="sm" onClick={check.retry}>Retry</Button></div>
            )}
            {assigning && check?.status === "ready" && !available && (
              <div role="alert">This option is not available. <Button size="sm" onClick={retry}>Refresh options</Button></div>
            )}
            {assigning && shown && check?.data?.takenIds?.includes(shown.id) && <p>{TAKEN_WORDS}</p>}
            {assigning && shown && check?.data?.unmetIds.includes(shown.id) && <p>Prerequisite not met</p>}
            {unmetBy(shown) && <p className={styles.unmet}>{unmetBy(shown)}</p>}
            {oathIssue && <p role="note" className={styles.unmet}>{oathIssue}</p>}
            {shown ? (
              <OptionPreview detail={shown} fixedKind={linked ? undefined : activeKind} onOpenReference={openReference} />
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
