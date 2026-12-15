import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { FiChevronRight, FiCornerDownLeft, FiFolder, FiSearch, FiVolume2, FiX } from "react-icons/fi";
import { LuFolderOpen } from "react-icons/lu";
import { keepInView, kindProps, PickerFooter, type KeyHint } from "./pickerParts.js";
import {
  flattenSoundTree,
  folderRowId,
  formatDuration,
  type FolderEntry,
  type PickerKind,
  type PickerTarget,
  type SoundTreeRow,
} from "./soundTree.js";
import styles from "./Picker.module.css";

export const PAGE_SIZE = 50;
const TREE_ROW_HEIGHT = 32;
const TREE_VIRTUAL_THRESHOLD = 80;
const TREE_OVERSCAN = 12;
/** Rows rendered around the active row when the viewport has no measured height (jsdom). */
const TREE_FALLBACK_SPAN = 60;

/** The search, the highlighted row (the first one when unset) and how many rows are listed. */
export interface PickerView {
  query: string;
  active?: string;
  limit: number;
}

export const emptyView: PickerView = { query: "", limit: PAGE_SIZE };

/** One `role="option"` row of the list. */
export interface PickerRow {
  id: string;
  /** Plain name for the live status line. */
  name: string;
  /** Overrides the accessible name computed from the content. */
  label?: string;
  /** Sound search results use the same folder context as the tree. */
  folderPath?: string;
  dividerAfter?: boolean;
  content: ReactNode;
  choose: () => void;
}

/** The sound folders, shown instead of the list while the search is empty. */
interface PickerTree<T extends PickerTarget = PickerTarget> {
  label: string;
  /** Colours the open folders and file icons. */
  kind?: PickerKind;
  directory: FolderEntry[];
  targets: T[];
  expandedIds: ReadonlySet<number>;
  onExpandedIdsChange: (expandedIds: ReadonlySet<number>) => void;
  onChoose: (target: T) => void;
  rowId?: (target: T) => string;
  /** Overrides the accessible name computed from the row. */
  rowLabel?: (target: T) => string;
  /** Replaces the speaker icon before a sound's name. */
  renderLead?: (target: T) => ReactNode;
  /** After a sound's duration. */
  renderTrailing?: (target: T) => ReactNode;
}

interface PickerBrowserProps<T extends PickerTarget> {
  inputRef: RefObject<HTMLInputElement | null>;
  /** Accessible name of the search field. */
  label: string;
  placeholder: string;
  view: PickerView;
  onViewChange: (change: Partial<PickerView>) => void;
  /** Every row for the current query; the browser lists them in batches. */
  rows: PickerRow[];
  listLabel: string;
  /** Offered when a search has no rows, for example to search more widely. */
  fallbackRow?: PickerRow;
  /** The highlighted row does not exist, and Enter must not pick another one for it. */
  noDefaultActive?: boolean;
  tree?: PickerTree<T>;
  /** Opt in to following the pointer and showing the highlighted sound's folder outside the scroll area. */
  soundFolder?: {
    visible: boolean;
    render: (path: string | undefined) => ReactNode;
  };
  /** Before the text in the search field, such as a scope chip. */
  fieldStart?: ReactNode;
  fieldEnd?: ReactNode;
  /** What is being listed, for the live status line. */
  scopeLabel: string;
  notices?: string[];
  emptyText: string;
  hints: KeyHint[];
  footerAction?: ReactNode;
  /** Backspace in an empty search. */
  onBack?: () => void;
  /** Shift+Enter on the highlighted row. */
  onShiftEnter?: (rowId: string) => void;
}

/** Shown on the highlighted row only. */
export const enterHint = (
  <span className={styles.rowKeyHint} aria-hidden="true"><FiCornerDownLeft /></span>
);

/**
 * A search field over a ranked list, or over the sound folders while the search is empty. Focus
 * stays in the field; the highlighted row is its `aria-activedescendant`. The caller owns the view,
 * so it can keep one per page. Clearing a search returns to the tree row and scroll position it
 * started from.
 */
export function PickerBrowser<T extends PickerTarget = PickerTarget>({
  inputRef, label, placeholder, view, onViewChange, rows, listLabel, fallbackRow, noDefaultActive = false, tree,
  soundFolder, fieldStart, fieldEnd, scopeLabel, notices = [], emptyText, hints, footerAction, onBack, onShiftEnter,
}: PickerBrowserProps<T>) {
  const { query, active, limit } = view;
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLUListElement>(null);
  const beforeSearch = useRef<{ active?: string; scrollTop: number } | null>(null);
  const pendingScrollTop = useRef<number | null>(null);
  const listId = useId();

  const searching = query.trim() !== "";
  const shownTree = searching ? undefined : tree;

  const setQuery = (value: string) => {
    const willSearch = value.trim() !== "";
    const change: Partial<PickerView> = { query: value, active: undefined, limit: PAGE_SIZE };
    if (tree && !searching && willSearch) {
      beforeSearch.current = { active, scrollTop: bodyRef.current?.scrollTop ?? 0 };
    } else if (tree && searching && !willSearch && beforeSearch.current) {
      change.active = beforeSearch.current.active;
      pendingScrollTop.current = beforeSearch.current.scrollTop;
      setScrollTop(beforeSearch.current.scrollTop);
      beforeSearch.current = null;
    }
    onViewChange(change);
  };

  // ===== List =====
  const visibleRows = rows.slice(0, limit);
  if (visibleRows.length < rows.length) {
    visibleRows.push({
      id: "more",
      name: "Show more results",
      choose: () => onViewChange({ limit: limit + PAGE_SIZE, active: rows[limit].id }),
      content: (
        <>
          Show more results
          <span className={styles.rowMeta}>Showing {limit} of {rows.length}</span>
        </>
      ),
    });
  }
  if (searching && rows.length === 0 && fallbackRow) visibleRows.push(fallbackRow);
  const listIndex = visibleRows.findIndex(row => row.id === active);
  const activeListIndex = listIndex >= 0 ? listIndex : noDefaultActive ? -1 : 0;

  // ===== Tree =====
  const { directory, targets, expandedIds, rowId } = shownTree ?? {};
  const treeRows = useMemo(
    () => (directory && targets && expandedIds ? flattenSoundTree(directory, targets, expandedIds, rowId) : []),
    [directory, targets, expandedIds, rowId],
  );
  const activeTreeIndex = Math.max(0, treeRows.findIndex(row => row.id === active));
  const virtualized = treeRows.length > TREE_VIRTUAL_THRESHOLD;
  let windowStart = 0;
  let windowEnd = treeRows.length;
  if (virtualized && viewportHeight === 0) {
    windowStart = Math.max(
      0,
      Math.min(activeTreeIndex - Math.floor(TREE_FALLBACK_SPAN / 2), treeRows.length - TREE_FALLBACK_SPAN),
    );
    windowEnd = Math.min(treeRows.length, windowStart + TREE_FALLBACK_SPAN);
  } else if (virtualized) {
    windowStart = Math.max(0, Math.floor(scrollTop / TREE_ROW_HEIGHT) - TREE_OVERSCAN);
    windowEnd = Math.min(treeRows.length, Math.ceil((scrollTop + viewportHeight) / TREE_ROW_HEIGHT) + TREE_OVERSCAN);
  }

  const activeRow = shownTree ? treeRows[activeTreeIndex] : visibleRows[activeListIndex];
  const folderPath = activeRow && "kind" in activeRow
    ? activeRow.kind === "folder" ? activeRow.fullPath : activeRow.target.folderPath
    : activeRow?.folderPath;
  const activeId = activeRow?.id;
  const followPointer = (id: string) => soundFolder?.visible && id !== activeId
    ? () => onViewChange({ active: id })
    : undefined;
  const activeDomId = activeId ? `${listId}-${activeId}` : undefined;

  const setFolderExpanded = (folderId: number, expanded: boolean) => {
    if (!shownTree) return;
    const next = new Set(shownTree.expandedIds);
    if (expanded) next.add(folderId);
    else next.delete(folderId);
    shownTree.onExpandedIdsChange(next);
  };

  /** Scrolls a virtualized tree before rendering, so the new window already holds the row. */
  const revealTreeIndex = (index: number) => {
    const body = bodyRef.current;
    const list = treeRef.current;
    if (!virtualized || !body || !list || viewportHeight === 0) return;
    const offset = list.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    const top = offset + index * TREE_ROW_HEIGHT;
    let next = body.scrollTop;
    if (top < next) next = top;
    else if (top + TREE_ROW_HEIGHT > next + body.clientHeight) next = top + TREE_ROW_HEIGHT - body.clientHeight;
    if (next !== body.scrollTop) {
      body.scrollTop = next;
      setScrollTop(next);
    }
  };
  const moveTree = (index: number) => {
    const row = treeRows[index];
    if (!row) return;
    revealTreeIndex(index);
    onViewChange({ active: row.id });
  };
  const activateTreeRow = (row: SoundTreeRow<T>) => {
    onViewChange({ active: row.id });
    if (row.kind === "folder") setFolderExpanded(row.folderId, !row.expanded);
    else shownTree?.onChoose(row.target);
  };

  // ===== Keyboard =====
  /** Returns whether the key was handled. Left, Right, Home and End stay with the caret once text is typed. */
  const treeKey = (key: string): boolean => {
    const row = treeRows[activeTreeIndex];
    if (!row || (query !== "" && ["Home", "End", "ArrowLeft", "ArrowRight"].includes(key))) return false;
    switch (key) {
      case "ArrowDown":
        moveTree(Math.min(activeTreeIndex + 1, treeRows.length - 1));
        return true;
      case "ArrowUp":
        moveTree(Math.max(activeTreeIndex - 1, 0));
        return true;
      case "Home":
        moveTree(0);
        return true;
      case "End":
        moveTree(treeRows.length - 1);
        return true;
      case "ArrowRight":
        if (row.kind === "folder") {
          if (!row.expanded) setFolderExpanded(row.folderId, true);
          else if (treeRows[activeTreeIndex + 1]?.parentFolderId === row.folderId) moveTree(activeTreeIndex + 1);
        }
        return true;
      case "ArrowLeft":
        if (row.kind === "folder" && row.expanded) setFolderExpanded(row.folderId, false);
        else if (row.parentFolderId !== null) {
          const parentId = folderRowId(row.parentFolderId);
          moveTree(treeRows.findIndex(candidate => candidate.id === parentId));
        }
        return true;
      case "Enter":
        activateTreeRow(row);
        return true;
      default:
        return false;
    }
  };

  const listKey = (key: string): boolean => {
    if (key === "ArrowDown" || key === "ArrowUp") {
      const last = visibleRows.length - 1;
      const next = activeListIndex < 0
        ? (key === "ArrowDown" ? 0 : last)
        : Math.max(0, Math.min(activeListIndex + (key === "ArrowDown" ? 1 : -1), last));
      if (visibleRows[next]) onViewChange({ active: visibleRows[next].id });
      return true;
    }
    const row = visibleRows[activeListIndex];
    if (key !== "Enter" || !row) return false;
    row.choose();
    return true;
  };

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Backspace" && query === "" && onBack) {
      event.preventDefault();
      onBack();
    } else if (event.key === "Enter" && event.shiftKey && onShiftEnter) {
      event.preventDefault();
      if (activeId) onShiftEnter(activeId);
    } else if (shownTree ? treeKey(event.key) : listKey(event.key)) {
      event.preventDefault();
    }
  };

  // ===== Effects =====
  useLayoutEffect(() => {
    if (activeDomId) keepInView(bodyRef.current, document.getElementById(activeDomId));
  }, [activeDomId, listLabel]);

  // Runs after the scroll-into-view above, so a restored tree position wins.
  useLayoutEffect(() => {
    if (pendingScrollTop.current === null || !bodyRef.current) return;
    bodyRef.current.scrollTop = pendingScrollTop.current;
    pendingScrollTop.current = null;
  });

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const observer = new ResizeObserver(() => setViewportHeight(body.clientHeight));
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  // ===== Render =====
  const isEmpty = shownTree ? treeRows.length === 0 : visibleRows.length === 0;
  const matchCount = rows.length > limit ? `${limit} of ${rows.length}` : `${rows.length}`;
  const statusText = [
    scopeLabel,
    searching && `${rows.length} ${rows.length === 1 ? "match" : "matches"}`,
    activeRow?.name,
  ].filter(Boolean).join(" · ");

  const renderTreeRow = (row: SoundTreeRow<T>, style?: CSSProperties) => {
    const duration = row.kind === "file" ? formatDuration(row.target.duration) : undefined;
    return (
      // The combobox owns keyboard focus through aria-activedescendant.
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events
      <li
        key={row.id}
        id={`${listId}-${row.id}`}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-posinset={row.posInSet}
        aria-setsize={row.setSize}
        aria-expanded={row.kind === "folder" ? row.expanded : undefined}
        aria-selected={row.id === activeId}
        aria-label={row.kind === "file" ? shownTree?.rowLabel?.(row.target) : undefined}
        data-expanded={row.kind === "folder" && row.expanded ? "true" : undefined}
        title={row.fullPath}
        style={style}
        className={styles.treeRow}
        onMouseDown={event => event.preventDefault()}
        onMouseMove={followPointer(row.id)}
        onClick={() => activateTreeRow(row)}
      >
        {row.visualDepth > 0 && (
          <span className={styles.treeGuides} aria-hidden="true">
            {Array.from({ length: row.visualDepth }, (_, index) => <span key={index} className={styles.treeGuide} />)}
          </span>
        )}
        {row.kind === "folder" ? (
          <>
            <FiChevronRight className={styles.treeChevron} aria-hidden="true" />
            {row.expanded
              ? <LuFolderOpen className={styles.treeFolderIcon} aria-hidden="true" />
              : <FiFolder className={styles.treeFolderIcon} aria-hidden="true" />}
            <span className={styles.treeName}>{row.name}</span>
            {row.childCount > 0 && <span className={styles.treeCount} aria-hidden="true">{row.childCount}</span>}
          </>
        ) : (
          <>
            <span className={styles.treeChevronSpacer} aria-hidden="true" />
            {shownTree?.renderLead?.(row.target) ?? <FiVolume2 className={styles.treeFileIcon} aria-hidden="true" />}
            <span className={styles.treeName}>{row.name}</span>
            {row.target.duplicateInFolder && <> <span className={styles.treeDuplicateId}>#{row.target.id}</span></>}
            {duration && <> <span className={styles.treeDuration}>{duration}</span></>}
            {shownTree?.renderTrailing?.(row.target)}
          </>
        )}
        {enterHint}
      </li>
    );
  };
  /** The highlighted row stays mounted outside the window, so `aria-activedescendant` always resolves. */
  const renderOffscreenActive = (isOffscreen: boolean) => virtualized && isOffscreen && treeRows[activeTreeIndex]
    && renderTreeRow(treeRows[activeTreeIndex], {
      position: "absolute",
      top: activeTreeIndex * TREE_ROW_HEIGHT,
      left: 0,
      right: 0,
    });

  return (
    <>
      <div className={styles.searchBar}>
        <FiSearch className={styles.searchIcon} aria-hidden="true" />
        {fieldStart}
        <input
          ref={inputRef}
          className={styles.searchInput}
          type="text"
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-haspopup={shownTree ? "tree" : "listbox"}
          aria-controls={listId}
          aria-activedescendant={activeDomId}
          value={query}
          placeholder={placeholder}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={navigate}
        />
        {searching && <span className={styles.matchCount}>{matchCount}</span>}
        {query !== "" && (
          <button
            type="button"
            className={styles.clearButton}
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus({ preventScroll: true });
            }}
          >
            <FiX aria-hidden="true" />
          </button>
        )}
        {fieldEnd}
      </div>
      <div
        ref={bodyRef}
        className={styles.body}
        onScroll={event => {
          if (shownTree) setScrollTop(event.currentTarget.scrollTop);
        }}
      >
        {shownTree ? (
          <ul
            ref={treeRef}
            id={listId}
            role="tree"
            aria-label={shownTree.label}
            {...kindProps(shownTree.kind ?? "sfx", styles.treeList)}
            style={virtualized ? {
              paddingTop: windowStart * TREE_ROW_HEIGHT,
              paddingBottom: (treeRows.length - windowEnd) * TREE_ROW_HEIGHT,
            } : undefined}
          >
            {renderOffscreenActive(activeTreeIndex < windowStart)}
            {treeRows.slice(windowStart, windowEnd).map(row => renderTreeRow(row))}
            {renderOffscreenActive(activeTreeIndex >= windowEnd)}
          </ul>
        ) : (
          <ul id={listId} role="listbox" aria-label={listLabel} className={styles.results}>
            {visibleRows.map(row => (
              <Fragment key={row.id}>
                {/* The combobox owns keyboard focus through aria-activedescendant. */}
                {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
                <li
                  id={`${listId}-${row.id}`}
                  role="option"
                  aria-selected={row.id === activeId}
                  aria-label={row.label}
                  className={row.id === "more" ? styles.showMoreRow : styles.row}
                  onMouseDown={event => event.preventDefault()}
                  onMouseMove={followPointer(row.id)}
                  onClick={row.choose}
                >
                  {row.content}
                </li>
                {row.dividerAfter && <li role="presentation" className={styles.dividerRow} />}
              </Fragment>
            ))}
          </ul>
        )}
        {notices.map(notice => <p role="status" className={styles.notice} key={notice}>{notice}</p>)}
        {isEmpty && notices.length === 0 && <p className={styles.emptyState} role="status">{emptyText}</p>}
      </div>
      {soundFolder?.render(soundFolder.visible ? folderPath : undefined)}
      <PickerFooter hints={hints}>{footerAction}</PickerFooter>
      <p className="visually-hidden" role="status">{statusText}</p>
    </>
  );
}
