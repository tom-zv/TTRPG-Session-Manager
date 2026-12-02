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
import {
  FiCheck,
  FiChevronLeft,
  FiChevronRight,
  FiCornerDownLeft,
  FiFolder,
  FiPlayCircle,
  FiSearch,
  FiVolume2,
  FiX,
} from "react-icons/fi";
import { LuFolderOpen } from "react-icons/lu";
import type { NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { effectNames, effectTypes, useActionCatalog, type Target } from "./actionCatalog.js";
import { MixOptions, useActionTracks } from "./CollectionOptions.js";
import { effectIcon, effectSearchPlaceholder, highlightMatch, KeyHintBar, type KeyHint } from "./pickerMeta.js";
import {
  ancestorIdsForFile,
  flattenSoundTree,
  formatDuration,
  searchTargets,
  truncatePathKeepNearest,
  type SoundTreeRow,
} from "./soundTree.js";
import styles from "./ActionDialog.module.css";

type Level =
  | { kind: "root" }
  | { kind: "type"; type: NoteEffectType }
  | { kind: "playlist" | "ambience"; id: number; name: string };

interface Page {
  level: Level;
  query: string;
  active?: string;
  limit: number;
}

/** One `role="option"` row of the listbox views. */
interface ListRow {
  id: string;
  /** Plain name for the live status line. */
  name: string;
  /** Overrides the accessible name computed from the content. */
  label?: string;
  className?: string;
  dividerAfter?: boolean;
  content: ReactNode;
  choose: () => void;
}

/** The Sound tree as it was before a search, restored when the search is cleared. */
interface TreeSnapshot {
  expandedIds: ReadonlySet<number>;
  activeId?: string;
  scrollTop: number;
  beforeFoldersLoaded: boolean;
}

export interface EffectSelection {
  effect: NoteEffect;
  name: string;
}

export interface ActionBrowserProps {
  focusField: RefObject<HTMLInputElement | null>;
  editing?: EffectSelection;
  occupiedTypes?: ReadonlySet<NoteEffectType>;
  footerAction?: ReactNode;
  onChoose: (selection: EffectSelection) => void;
  onCancel?: () => void;
}

const PAGE_SIZE = 50;
const TREE_ROW_HEIGHT = 32;
const TREE_VIRTUAL_THRESHOLD = 80;
const TREE_OVERSCAN = 12;
/** Rows rendered around the active row when the viewport has no measured height (jsdom). */
const TREE_FALLBACK_SPAN = 60;

const page = (level: Level): Page => ({ level, query: "", limit: PAGE_SIZE });

function initialPages(editing?: EffectSelection): Page[] {
  const pages = [page({ kind: "root" })];
  if (!editing) return pages;

  const { effect, name } = editing;
  pages.push({ ...page({ kind: "type", type: effect.type }), active: `${effect.type}-${effect.id}` });
  if (effect.type === "playlist" || effect.type === "ambience") {
    pages.push({
      ...page({ kind: effect.type, id: effect.id, name }),
      limit: effect.type === "playlist" && effect.trackIndex !== undefined
        ? Math.max(PAGE_SIZE, effect.trackIndex + 2)
        : PAGE_SIZE,
      active: effect.type === "playlist"
        ? effect.trackIndex === undefined ? "usual" : `track-${effect.trackIndex}`
        : undefined,
    });
  }
  return pages;
}

function keepInView(container: HTMLElement, element: Element) {
  const viewport = container.getBoundingClientRect();
  const row = element.getBoundingClientRect();
  if (row.bottom > viewport.bottom) container.scrollTop += row.bottom - viewport.bottom;
  else if (row.top < viewport.top) container.scrollTop += row.top - viewport.top;
}

const keyHint = (
  <span className={styles.rowKeyHint} aria-hidden="true"><FiCornerDownLeft /></span>
);
const occupiedBadge = <span className={styles.occupiedBadge}>Already in cue</span>;
const pluralName = (type: NoteEffectType) => `${effectNames[type]}s`;

export function ActionBrowser({
  focusField, editing, occupiedTypes, footerAction, onChoose, onCancel,
}: ActionBrowserProps) {
  const [pages, setPages] = useState(() => initialPages(editing));
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [autoExpandedFor, setAutoExpandedFor] = useState<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLUListElement>(null);
  const treeSnapshot = useRef<TreeSnapshot | null>(null);
  const pendingScrollTop = useRef<number | null>(null);
  const popupId = useId();

  const current = pages[pages.length - 1];
  const { level, query } = current;
  const term = query.trim().toLowerCase();
  const scopedType = level.kind === "type" ? level.type : undefined;
  const inSfx = scopedType === "sfx";
  const sfxTree = inSfx && !term;
  const catalogTypes: NoteEffectType[] = scopedType ? [scopedType] : level.kind === "root" && term ? effectTypes : [];
  const { catalogs, directory, foldersLoaded } = useActionCatalog(new Set(catalogTypes));
  const collection = level.kind === "playlist" || level.kind === "ambience" ? level : null;
  const { tracks, loading: tracksLoading, error: tracksError } =
    useActionTracks(collection?.kind ?? "playlist", collection?.id ?? 0);
  const editingEffect = editing?.effect;
  const isOccupied = (type: NoteEffectType) => occupiedTypes?.has(type) ?? false;

  // Reveal the saved sound once both files and folders are known, so it shows up highlighted in the tree.
  const sfxTargets = catalogs.sfx.targets;
  const editingSoundId = editingEffect?.type === "sfx" ? editingEffect.id : null;
  if (editingSoundId !== null && foldersLoaded && sfxTargets && autoExpandedFor !== editingSoundId) {
    setAutoExpandedFor(editingSoundId);
    const ancestors = ancestorIdsForFile(sfxTargets, editingSoundId);
    if (ancestors.length > 0) setExpandedIds(previous => new Set([...previous, ...ancestors]));
  }

  // ===== Navigation =====
  const update = (change: Partial<Page>) =>
    setPages(stack => [...stack.slice(0, -1), { ...stack[stack.length - 1], ...change }]);
  const push = (next: Level, fromActive: string) =>
    setPages(stack => [...stack.slice(0, -1), { ...stack[stack.length - 1], active: fromActive }, page(next)]);
  const back = () => {
    treeSnapshot.current = null;
    setPages(stack => (stack.length > 1 ? stack.slice(0, -1) : stack));
  };

  const setQuery = (value: string) => {
    const nextTerm = value.trim().toLowerCase();
    if (inSfx && !term && nextTerm) {
      treeSnapshot.current = {
        expandedIds: new Set(expandedIds),
        activeId: current.active,
        scrollTop: bodyRef.current?.scrollTop ?? 0,
        beforeFoldersLoaded: !foldersLoaded,
      };
    } else if (inSfx && term && !nextTerm && treeSnapshot.current) {
      const snapshot = treeSnapshot.current;
      treeSnapshot.current = null;
      let nextExpanded = snapshot.expandedIds;
      if (snapshot.beforeFoldersLoaded && editingSoundId !== null && foldersLoaded && sfxTargets) {
        const ancestors = ancestorIdsForFile(sfxTargets, editingSoundId);
        if (ancestors.length > 0) nextExpanded = new Set([...snapshot.expandedIds, ...ancestors]);
      }
      setExpandedIds(nextExpanded);
      pendingScrollTop.current = snapshot.scrollTop;
      setScrollTop(snapshot.scrollTop);
      update({ query: value, active: snapshot.activeId, limit: PAGE_SIZE });
      return;
    }
    update({ query: value, active: undefined, limit: PAGE_SIZE });
  };
  const clearQuery = () => {
    setQuery("");
    focusField.current?.focus({ preventScroll: true });
  };
  const removeScope = () => {
    // Widen the same search to every action type.
    treeSnapshot.current = null;
    setPages([{ ...page({ kind: "root" }), query }]);
    focusField.current?.focus({ preventScroll: true });
  };

  const chooseTarget = (type: NoteEffectType, target: Target, rowId: string) => {
    const { id, name } = target;
    if (type === "playlist" || type === "ambience") {
      push({ kind: type, id, name }, rowId);
      return;
    }
    const effect: NoteEffect = type === "encounter" ? { type, id, system: "dnd5e" } : { type, id };
    update({ active: rowId });
    onChoose({ effect, name });
  };

  // ===== Listbox rows =====
  const highlight = (text: string) => (term ? highlightMatch(text, query, styles.matchHighlight) : text);

  const targetRow = (type: NoteEffectType, target: Target): ListRow => {
    const id = `${type}-${target.id}`;
    const duration = type === "sfx" ? formatDuration(target.duration) : undefined;
    const duplicateId = target.duplicateInFolder ? ` · #${target.id}` : "";
    let secondary: ReactNode = target.detail;
    if (level.kind === "root") {
      if (type === "sfx") {
        const path = truncatePathKeepNearest(target.folderPath ?? "");
        secondary = <>{effectNames.sfx}{path && <> · {highlight(path)}</>}{duplicateId}</>;
      } else {
        secondary = `${effectNames[type]}${target.detail ? ` · ${target.detail}` : ""}`;
      }
    } else if (type === "sfx") {
      secondary = <>{highlight(truncatePathKeepNearest(target.folderPath || "Library root"))}{duplicateId}</>;
    }
    return {
      id,
      name: target.name,
      choose: () => chooseTarget(type, target, id),
      content: (
        <>
          <span className={styles.rowIcon} data-effect={type}>{effectIcon(type)}</span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{highlight(target.name)}</span>
            {secondary && <span className={styles.rowSecondary}>{secondary}</span>}
          </span>
          <span className={styles.rowTrailing}>
            {duration && <span className={styles.rowMeta}>{duration}</span>}
            {isOccupied(type) && occupiedBadge}
            {keyHint}
            {(type === "playlist" || type === "ambience") && (
              <FiChevronRight className={styles.rowChevron} aria-hidden="true" />
            )}
          </span>
        </>
      ),
    };
  };

  let matches: { type: NoteEffectType; target: Target }[] = [];
  if (level.kind === "root" || level.kind === "type") {
    if (term) {
      matches = searchTargets(catalogTypes, catalogs, query);
    } else if (level.kind === "type" && level.type !== "sfx") {
      const { type } = level;
      matches = (catalogs[type].targets ?? []).map(target => ({ type, target }));
    }
  }

  const isEditingThis = level.kind === "playlist" && editingEffect?.type === "playlist" && editingEffect.id === level.id;
  const savedTrackIndex = isEditingThis ? editingEffect.trackIndex : undefined;
  const trackMatches = level.kind === "playlist"
    ? (tracks ?? []).flatMap((track, index) => {
      const number = String(index + 1);
      const title = track.name.trim() || `Track ${number}`;
      if (term && !title.toLowerCase().includes(term) && !number.includes(term) && !`track ${number}`.includes(term)) {
        return [];
      }
      return [{ index, title }];
    })
    : [];

  let rows: ListRow[] = [];
  if (level.kind === "root" && !term) {
    rows = effectTypes.map(type => ({
      id: type,
      name: effectNames[type],
      choose: () => push({ kind: "type", type }, type),
      content: (
        <>
          <span className={styles.rowIcon} data-effect={type}>{effectIcon(type)}</span>
          <span className={styles.rowMain}><span className={styles.rowTitle}>{effectNames[type]}</span></span>
          <span className={styles.rowTrailing}>
            {isOccupied(type) && occupiedBadge}
            {keyHint}
            <FiChevronRight className={styles.rowChevron} aria-hidden="true" />
          </span>
        </>
      ),
    }));
  } else if (level.kind === "playlist") {
    const { id, name } = level;
    const chooseTrack = (rowId: string, trackIndex?: number) => {
      update({ active: rowId });
      onChoose({ name, effect: { type: "playlist", id, ...(trackIndex !== undefined && { trackIndex }) } });
    };
    const savedCheck = (
      <>
        <FiCheck className={styles.savedCheck} aria-hidden="true" />
        <span className="visually-hidden">Current choice</span>
      </>
    );
    if (!term) {
      rows.push({
        id: "usual",
        name: "Usual start",
        label: "Usual start",
        dividerAfter: trackMatches.length > 0,
        choose: () => chooseTrack("usual"),
        content: (
          <>
            <span className={styles.rowIcon} data-effect="playlist"><FiPlayCircle aria-hidden="true" /></span>
            <span className={styles.rowMain}><span className={styles.rowTitle}>Usual start</span></span>
            <span className={styles.rowTrailing}>
              {isEditingThis && savedTrackIndex === undefined && <FiCheck className={styles.savedCheck} aria-hidden="true" />}
              {keyHint}
            </span>
          </>
        ),
      });
    }
    for (const { index, title } of trackMatches) {
      const rowId = `track-${index}`;
      rows.push({
        id: rowId,
        name: title,
        choose: () => chooseTrack(rowId, index),
        content: (
          <>
            <span className={styles.trackNumber} aria-hidden="true">{index + 1}</span>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{highlight(title)}</span>
              <span className={styles.rowSecondary}>{highlight(`Track ${index + 1}`)}</span>
            </span>
            <span className={styles.rowTrailing}>
              {isEditingThis && savedTrackIndex === index && savedCheck}
              {keyHint}
            </span>
          </>
        ),
      });
    }
  } else {
    rows = matches.map(({ type, target }) => targetRow(type, target));
  }

  const visibleRows = rows.slice(0, current.limit);
  if (visibleRows.length < rows.length) {
    const nextActive = rows[current.limit].id;
    visibleRows.push({
      id: "more",
      name: "Show more results",
      className: styles.showMoreRow,
      choose: () => update({ limit: current.limit + PAGE_SIZE, active: nextActive }),
      content: (
        <>
          Show more results
          <span className={styles.rowMeta}>Showing {current.limit} of {rows.length}</span>
        </>
      ),
    });
  }
  const unavailableSavedTrack =
    isEditingThis && savedTrackIndex !== undefined && Boolean(tracks) && !tracks?.[savedTrackIndex];
  const noDefaultActive =
    unavailableSavedTrack && !term && current.active === `track-${savedTrackIndex}`;
  const listIndex = visibleRows.findIndex(row => row.id === current.active);
  const activeListIndex = listIndex >= 0 ? listIndex : noDefaultActive ? -1 : 0;

  // ===== Sound tree =====
  const treeRows = useMemo(
    () => (sfxTree ? flattenSoundTree(directory, sfxTargets ?? [], expandedIds) : []),
    [sfxTree, directory, sfxTargets, expandedIds],
  );
  const treeIndex = treeRows.findIndex(row => row.id === current.active);
  const activeTreeIndex = treeIndex >= 0 ? treeIndex : 0;
  const virtualized = treeRows.length > TREE_VIRTUAL_THRESHOLD;
  let windowStart = 0;
  let windowEnd = treeRows.length;
  if (virtualized) {
    if (viewportHeight === 0) {
      windowStart = Math.max(
        0,
        Math.min(activeTreeIndex - Math.floor(TREE_FALLBACK_SPAN / 2), treeRows.length - TREE_FALLBACK_SPAN),
      );
      windowEnd = Math.min(treeRows.length, windowStart + TREE_FALLBACK_SPAN);
    } else {
      windowStart = Math.max(0, Math.floor(scrollTop / TREE_ROW_HEIGHT) - TREE_OVERSCAN);
      windowEnd = Math.min(treeRows.length, Math.ceil((scrollTop + viewportHeight) / TREE_ROW_HEIGHT) + TREE_OVERSCAN);
    }
  }
  const offscreenActiveRow =
    virtualized && (activeTreeIndex < windowStart || activeTreeIndex >= windowEnd)
      ? treeRows[activeTreeIndex]
      : undefined;

  const activeRowName = sfxTree ? treeRows[activeTreeIndex]?.name : visibleRows[activeListIndex]?.name;
  const activeId = sfxTree ? treeRows[activeTreeIndex]?.id : visibleRows[activeListIndex]?.id;
  const activeDomId = activeId ? `${popupId}-${activeId}` : undefined;

  const setFolderExpanded = (folderId: number, expanded: boolean) =>
    setExpandedIds(previous => {
      if (previous.has(folderId) === expanded) return previous;
      const next = new Set(previous);
      if (expanded) next.add(folderId);
      else next.delete(folderId);
      return next;
    });

  /** Scrolls a virtualized tree before rendering, so the new window already holds the row. */
  const revealTreeIndex = (index: number) => {
    const body = bodyRef.current;
    const tree = treeRef.current;
    if (!virtualized || !body || !tree || viewportHeight === 0) return;
    const offset = tree.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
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
    update({ active: row.id });
  };
  const activateTreeRow = (row: SoundTreeRow) => {
    if (row.kind === "folder") {
      setFolderExpanded(row.folderId, !row.expanded);
      update({ active: row.id });
    } else {
      update({ active: row.id });
      onChoose({ effect: { type: "sfx", id: row.fileId }, name: row.name });
    }
  };

  /** Returns whether the key was handled. Left, Right, Home and End stay with the caret once text is typed. */
  const treeKey = (key: string): boolean => {
    const row = treeRows[activeTreeIndex];
    if (!row) return false;
    const caretFree = query === "";
    switch (key) {
      case "ArrowDown":
        moveTree(Math.min(activeTreeIndex + 1, treeRows.length - 1));
        return true;
      case "ArrowUp":
        moveTree(Math.max(activeTreeIndex - 1, 0));
        return true;
      case "Home":
        if (!caretFree) return false;
        moveTree(0);
        return true;
      case "End":
        if (!caretFree) return false;
        moveTree(treeRows.length - 1);
        return true;
      case "ArrowRight":
        if (!caretFree) return false;
        if (row.kind === "folder") {
          if (!row.expanded) setFolderExpanded(row.folderId, true);
          else if (treeRows[activeTreeIndex + 1]?.parentFolderId === row.folderId) moveTree(activeTreeIndex + 1);
        }
        return true;
      case "ArrowLeft":
        if (!caretFree) return false;
        if (row.kind === "folder" && row.expanded) setFolderExpanded(row.folderId, false);
        else if (row.parentFolderId !== null) {
          moveTree(treeRows.findIndex(candidate => candidate.id === `folder-${row.parentFolderId}`));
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
      if (visibleRows.length > 0) {
        const next = activeListIndex < 0
          ? (key === "ArrowDown" ? 0 : visibleRows.length - 1)
          : Math.max(0, Math.min(activeListIndex + (key === "ArrowDown" ? 1 : -1), visibleRows.length - 1));
        update({ active: visibleRows[next].id });
      }
      return true;
    }
    if (key === "Enter") {
      const row = visibleRows[activeListIndex];
      if (!row) return false;
      row.choose();
      return true;
    }
    return false;
  };

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Backspace" && query === "" && pages.length > 1) {
      event.preventDefault();
      back();
      return;
    }
    if (sfxTree ? treeKey(event.key) : listKey(event.key)) event.preventDefault();
  };

  // ===== Effects =====
  const previousLevel = useRef(level);
  useLayoutEffect(() => {
    if (previousLevel.current !== level) focusField.current?.focus({ preventScroll: true });
    previousLevel.current = level;
  }, [level, focusField]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !activeDomId) return;
    const element = document.getElementById(activeDomId);
    if (element && body.contains(element)) keepInView(body, element);
  }, [activeDomId, level]);

  // Runs after the scroll-into-view above, so a restored tree position wins.
  useLayoutEffect(() => {
    const target = pendingScrollTop.current;
    const body = bodyRef.current;
    if (target === null || !body) return;
    pendingScrollTop.current = null;
    body.scrollTop = target;
  });

  const mix = level.kind === "ambience";
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setViewportHeight(body.clientHeight));
    observer.observe(body);
    return () => observer.disconnect();
  }, [mix]);

  // ===== Notices & labels =====
  const notices = catalogTypes.flatMap(type => {
    const { unavailable, error, loading } = catalogs[type];
    if (unavailable) return [unavailable];
    if (error) return [`Could not load ${effectNames[type].toLowerCase()} targets.`];
    if (loading) return [`Loading ${effectNames[type].toLowerCase()} targets…`];
    return [];
  });
  if (level.kind === "playlist") {
    if (tracksLoading) notices.push("Loading tracks…");
    if (tracksError) notices.push("Could not load tracks.");
    if (tracks?.length === 0) notices.push("This playlist has no tracks.");
    if (isEditingThis && savedTrackIndex !== undefined && tracks && !tracks[savedTrackIndex]) {
      notices.push(`Track ${savedTrackIndex + 1} is unavailable.`);
    }
  }

  const matchTotal = level.kind === "playlist" ? trackMatches.length : matches.length;
  const matchCountText = matchTotal > current.limit ? `${current.limit} of ${matchTotal}` : `${matchTotal}`;
  const scopeLabel = level.kind === "root"
    ? term ? "All actions" : "Action types"
    : level.kind === "type" ? pluralName(level.type) : level.name;
  const listLabel = level.kind === "playlist" ? `Tracks in ${level.name}` : scopeLabel;
  const isEmpty = sfxTree ? treeRows.length === 0 : visibleRows.length === 0;
  const emptyText = term
    ? "No matches."
    : level.kind === "type" ? `No ${pluralName(level.type).toLowerCase()} yet.` : "Nothing to show.";
  const statusText = [
    scopeLabel,
    term && `${matchTotal} ${matchTotal === 1 ? "match" : "matches"}`,
    activeRowName,
  ].filter(Boolean).join(" · ");
  const hints: KeyHint[] = sfxTree
    ? [{ keys: ["↑", "↓"], label: "Navigate" }, { keys: ["←", "→"], label: "Folder" }]
    : [{ keys: ["↑", "↓"], label: "Navigate" }, { keys: ["↵"], label: level.kind === "root" && !term ? "Open" : "Choose" }];

  // ===== Render =====
  const renderTreeRow = (row: SoundTreeRow, style?: CSSProperties) => {
    const duration = row.kind === "file" ? formatDuration(row.duration) : undefined;
    return (
      // The combobox owns keyboard focus through aria-activedescendant.
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events
      <li
        key={row.id}
        id={`${popupId}-${row.id}`}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-posinset={row.posInSet}
        aria-setsize={row.setSize}
        aria-expanded={row.kind === "folder" ? row.expanded : undefined}
        aria-selected={row.id === activeId}
        data-kind={row.kind}
        data-expanded={row.kind === "folder" && row.expanded ? "true" : undefined}
        title={row.fullPath}
        style={style}
        className={styles.treeRow}
        onMouseDown={event => event.preventDefault()}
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
            <FiVolume2 className={styles.treeFileIcon} aria-hidden="true" />
            <span className={styles.treeName}>{row.name}</span>
            {row.duplicateInFolder && <> <span className={styles.treeDuplicateId}>#{row.fileId}</span></>}
            {duration && <> <span className={styles.treeDuration}>{duration}</span></>}
          </>
        )}
        {keyHint}
      </li>
    );
  };

  return (
    // The listener handles the browser's Back shortcut from its controls.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={styles.shell}
      onKeyDown={event => {
        if (event.altKey && event.key === "ArrowLeft" && pages.length > 1) {
          event.preventDefault();
          back();
        }
      }}
    >
      {collection && (
        <div className={styles.subHeader}>
          <Button size="sm" variant="ghost" icon={<FiChevronLeft aria-hidden="true" />} onClick={back}>Back</Button>
          <span className={styles.subHeaderIcon} data-effect={collection.kind}>{effectIcon(collection.kind)}</span>
          <span className={styles.subHeaderTitle}>{collection.name}</span>
          {onCancel && (
            <Button className={styles.cancelEffect} size="sm" variant="ghost" onClick={onCancel}>Cancel effect</Button>
          )}
        </div>
      )}
      {level.kind === "ambience" ? (
        <MixOptions
          key={level.id}
          tracks={tracks}
          loading={tracksLoading}
          error={tracksError}
          selected={editingEffect?.type === "ambience" && editingEffect.id === level.id ? editingEffect.fileIds : undefined}
          footerAction={footerAction}
          onChoose={fileIds =>
            onChoose({ name: level.name, effect: { type: "ambience", id: level.id, ...(fileIds && { fileIds }) } })}
        />
      ) : (
        <>
          <div className={styles.commandBar}>
            <FiSearch className={styles.commandIcon} aria-hidden="true" />
            {level.kind === "type" && (
              <span className={styles.scopeChip} data-effect={level.type}>
                {effectIcon(level.type)}
                <span className={styles.scopeChipLabel}>{effectNames[level.type]}</span>
                <button
                  type="button"
                  className={styles.scopeChipRemove}
                  aria-label={`Remove ${effectNames[level.type]} scope`}
                  onClick={removeScope}
                >
                  <FiX aria-hidden="true" />
                </button>
              </span>
            )}
            <input
              ref={focusField}
              className={styles.commandInput}
              type="text"
              role="combobox"
              aria-label={level.kind === "playlist" ? "Search tracks" : "Search action targets"}
              aria-autocomplete="list"
              aria-expanded="true"
              aria-haspopup={sfxTree ? "tree" : "listbox"}
              aria-controls={popupId}
              aria-activedescendant={activeDomId}
              value={query}
              placeholder={effectSearchPlaceholder(
                level.kind === "playlist" ? "playlist-track" : level.kind === "type" ? level.type : undefined,
              )}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={navigate}
            />
            {term && <span className={styles.matchCount}>{matchCountText}</span>}
            {query !== "" && (
              <button type="button" className={styles.clearButton} aria-label="Clear search" onClick={clearQuery}>
                <FiX aria-hidden="true" />
              </button>
            )}
            {level.kind !== "playlist" && onCancel && (
              <Button className={styles.cancelEffect} size="sm" variant="ghost" onClick={onCancel}>Cancel effect</Button>
            )}
          </div>
          <div
            ref={bodyRef}
            className={styles.body}
            onScroll={event => {
              if (sfxTree) setScrollTop(event.currentTarget.scrollTop);
            }}
          >
            {sfxTree ? (
              <ul
                ref={treeRef}
                id={popupId}
                role="tree"
                aria-label="Sound effects"
                className={styles.treeList}
                style={virtualized ? {
                  paddingTop: windowStart * TREE_ROW_HEIGHT,
                  paddingBottom: (treeRows.length - windowEnd) * TREE_ROW_HEIGHT,
                } : undefined}
              >
                {offscreenActiveRow && activeTreeIndex < windowStart && renderTreeRow(offscreenActiveRow, {
                  position: "absolute",
                  top: activeTreeIndex * TREE_ROW_HEIGHT,
                  left: 0,
                  right: 0,
                })}
                {treeRows.slice(windowStart, windowEnd).map(row => renderTreeRow(row))}
                {offscreenActiveRow && activeTreeIndex >= windowEnd && renderTreeRow(offscreenActiveRow, {
                  position: "absolute",
                  top: activeTreeIndex * TREE_ROW_HEIGHT,
                  left: 0,
                  right: 0,
                })}
              </ul>
            ) : (
              <ul id={popupId} role="listbox" aria-label={listLabel} className={styles.results}>
                {visibleRows.map(row => (
                  <Fragment key={row.id}>
                    {/* The combobox owns keyboard focus through aria-activedescendant. */}
                    {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
                    <li
                      id={`${popupId}-${row.id}`}
                      role="option"
                      aria-selected={row.id === activeId}
                      aria-label={row.label}
                      className={row.className ?? styles.row}
                      onMouseDown={event => event.preventDefault()}
                      onClick={row.choose}
                    >
                      {row.content}
                    </li>
                    {row.dividerAfter && <li role="presentation" className={styles.dividerRow} />}
                  </Fragment>
                ))}
              </ul>
            )}
            {notices.map(notice => <p role="status" className={styles.status} key={notice}>{notice}</p>)}
            {isEmpty && notices.length === 0 && <p className={styles.emptyState} role="status">{emptyText}</p>}
          </div>
          <div className={styles.footer}>
            <KeyHintBar hints={hints} />
            {footerAction && <div className={styles.footerActions}>{footerAction}</div>}
          </div>
        </>
      )}
      <p className="visually-hidden" role="status">{statusText}</p>
    </div>
  );
}
