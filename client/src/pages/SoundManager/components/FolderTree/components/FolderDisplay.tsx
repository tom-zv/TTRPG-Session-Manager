import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { folderRowId } from "src/components/Picker/soundTree.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import { useLibraryMenu } from "../hooks/useLibraryMenu.js";
import { isSeedFolder } from "../utils/folderRules.js";
import type { LibraryRow } from "../utils/libraryRows.js";
import FileDisplay from "./FileDisplay.js";
import FolderHeader from "./FolderHeader.js";
import styles from "../FolderTree.module.css";

const ROW_HEIGHT = 28;
const OVERSCAN = 12;
const WINDOW_THRESHOLD = 80;

export default function FolderDisplay() {
  const {
    rows, foldersById, selectedFileIds, setExpanded, handleFileSelect, search,
    fileSelection, requestDeleteFiles, requestDeleteFolder,
  } = useFolderTree();
  const libraryMenu = useLibraryMenu();
  const list = useRef<HTMLUListElement>(null);
  const help = useId();
  const [treeActive, setTreeActive] = useState<string>();
  const [resultActive, setResultActive] = useState<string>();
  const searching = Boolean(search.trim());
  const active = searching ? resultActive : treeActive;
  const setActive = searching ? setResultActive : setTreeActive;
  const treeScroll = useRef(0);
  const [dragged, setDragged] = useState<string>();
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);
  const pendingFocus = useRef(false);
  const activeIndex = Math.max(0, rows.findIndex(row => row.id === active));

  useLayoutEffect(() => {
    const element = list.current!;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = list.current!;
    if (searching) setResultActive(undefined);
    element.scrollTop = searching ? 0 : treeScroll.current;
    setScrollTop(element.scrollTop);
  }, [search, searching]);

  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const item = list.current?.querySelector<HTMLElement>('[tabindex="0"]');
    item?.focus();
    item?.scrollIntoView?.({ block: "nearest" });
    pendingFocus.current = false;
  }, [active]);

  function activate(event: MouseEvent | KeyboardEvent, row: LibraryRow) {
    if (row.kind === "folder") setExpanded(row.folderId, !row.expanded);
    else handleFileSelect(row.target.file, event.ctrlKey || event.metaKey, event.shiftKey);
  }

  function onKeyDown(event: KeyboardEvent<HTMLLIElement>, row: LibraryRow, index: number) {
    const item = event.currentTarget;
    const actions = () => Array.from(item.querySelectorAll<HTMLButtonElement>("button:enabled"));
    if (event.target !== item) {
      if (event.key === "Escape" || event.key === "F2") item.focus();
      else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        const buttons = actions();
        const next = buttons.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowRight" ? 1 : -1);
        buttons.at(next % buttons.length)?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    function move(next: number) {
      const target = rows[next];
      if (!target) return;
      pendingFocus.current = true;
      setActive(target.id);
    }

    switch (event.key) {
      case "F2": actions()[0]?.focus(); break;
      case "Escape":
        if (!selectedFileIds.length) return;
        fileSelection.clearSelection();
        break;
      case "Delete":
        if (row.kind === "file") requestDeleteFiles(selectedFileIds.includes(row.target.id) ? undefined : [row.target.file]);
        else if (!isSeedFolder(row.folderId)) void requestDeleteFolder(foldersById.get(row.folderId)!);
        break;
      case "Enter":
      case " ": activate(event, row); break;
      case "ArrowDown": move(index + 1); break;
      case "ArrowUp": move(index - 1); break;
      case "ArrowRight":
        if (row.kind === "folder" && row.childCount) {
          if (row.expanded) move(index + 1);
          else setExpanded(row.folderId, true);
        }
        break;
      case "ArrowLeft":
        if (row.kind === "folder" && row.expanded && row.childCount) setExpanded(row.folderId, false);
        else if (row.parentFolderId !== null) {
          const parent = folderRowId(row.parentFolderId);
          move(rows.findIndex(candidate => candidate.id === parent));
        }
        break;
      default: return;
    }
    event.preventDefault();
  }

  // Keep the focus and native drag source alive even when the viewport scrolls away.
  const windowed = rows.length > WINDOW_THRESHOLD;
  const page = height || 30 * ROW_HEIGHT;
  const top = Math.min(scrollTop, Math.max(0, rows.length * ROW_HEIGHT - page));
  const first = windowed ? Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN) : 0;
  const end = windowed ? Math.min(rows.length, Math.ceil((top + page) / ROW_HEIGHT) + OVERSCAN) : rows.length;
  const indices = new Set<number>();
  for (let i = first; i < end; i++) indices.add(i);
  if (rows.length) indices.add(activeIndex);
  const dragIndex = dragged ? rows.findIndex(row => row.id === dragged) : -1;
  if (dragIndex >= 0) indices.add(dragIndex);
  const visible = [...indices].sort((a, b) => a - b);

  return (
    <>
      <span id={help} className="visually-hidden">F2 for actions, left and right to choose, Escape to return.</span>
      {searching && !rows.length && <p role="status">No matches.</p>}
      <ul ref={list} role="tree" aria-label="Audio library" aria-multiselectable="true" aria-describedby={help}
        className={styles.tree} style={{ "--tree-row-height": ROW_HEIGHT + "px" } as CSSProperties}
        onScroll={event => {
          if (!searching) treeScroll.current = event.currentTarget.scrollTop;
          setScrollTop(event.currentTarget.scrollTop);
        }}>
        {visible.map((index, position) => {
          const row = rows[index];
          const folder = row.kind === "folder";
          const gap = index - (visible[position - 1] ?? -1) - 1;
          return (
            <li key={row.id} role="treeitem" className={styles.item}
              style={{ marginTop: gap * ROW_HEIGHT }}
              aria-level={row.depth + 1} aria-setsize={row.setSize} aria-posinset={row.posInSet}
              aria-expanded={folder && row.childCount ? row.expanded : undefined}
              aria-selected={folder ? undefined : selectedFileIds.includes(row.target.id)}
              aria-label={searching ? row.fullPath : row.name}
              tabIndex={index === activeIndex ? 0 : -1}
              onFocus={() => setActive(row.id)}
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                activate(event, row);
              }}
              onContextMenu={event => libraryMenu.open(event, folder ? { folderId: row.folderId } : { fileId: row.target.id })}
              onKeyDown={event => onKeyDown(event, row, index)}
              onDragStartCapture={() => setDragged(row.id)}
              onDragEndCapture={() => setDragged(undefined)}>
              {folder ? (
                <FolderHeader folder={foldersById.get(row.folderId)!} level={row.visualDepth}
                  isOpen={row.expanded} hasContents={row.childCount > 0} />
              ) : (
                <FileDisplay file={row.target.file} level={row.visualDepth} path={searching ? row.target.folderPath : undefined} />
              )}
            </li>
          );
        })}
        {windowed && <li role="none" style={{ height: (rows.length - (visible.at(-1) ?? -1) - 1) * ROW_HEIGHT }} />}
      </ul>
      {libraryMenu.menu}
    </>
  );
}
