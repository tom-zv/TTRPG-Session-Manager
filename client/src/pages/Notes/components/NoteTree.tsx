import { useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  FiBookOpen,
  FiChevronRight,
  FiChevronsUp,
  FiFileText,
  FiFolder,
  FiRefreshCw,
  FiSearch,
  FiX,
} from "react-icons/fi";
import { MdExpandMore } from "react-icons/md";
import type { NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { NOTE_PATH_MIME } from "../services/noteDrag.js";
import styles from "./Notes.module.css";

type Folder = {
  notes: NoteTreeEntryDTO[];
  folders: Map<string, Folder>;
};

const emptyFolder = (): Folder => ({ notes: [], folders: new Map() });

function groupNotes(notes: NoteTreeEntryDTO[]): Folder {
  const root = emptyFolder();
  for (const note of notes) {
    const segments = note.path.split("/");
    segments.pop();
    let folder = root;
    for (const segment of segments) {
      let child = folder.folders.get(segment);
      if (!child) {
        child = emptyFolder();
        folder.folders.set(segment, child);
      }
      folder = child;
    }
    folder.notes.push(note);
  }
  return root;
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function ancestorFolders(path: string | null): string[] {
  if (!path || !path.includes("/")) return [];
  const parts = path.split("/");
  parts.pop();
  const ancestors: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    ancestors.push(parts.slice(0, index + 1).join("/"));
  }
  return ancestors;
}

function highlightMatch(text: string, query: string): ReactNode {
  if (!query) return text;
  const index = text.toLowerCase().indexOf(query);
  if (index === -1) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark className={styles.matchHighlight}>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

type NoteTreeProps = {
  notes: NoteTreeEntryDTO[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onOpenNewTab?: (path: string) => void;
  truncated: boolean;
  collapsed?: boolean;
  onRefresh?: () => void;
  isRefreshing?: boolean;
};

export function NoteTree({
  notes,
  selectedPath,
  onSelect,
  onOpenNewTab,
  truncated,
  collapsed = false,
  onRefresh,
  isRefreshing = false,
}: NoteTreeProps) {
  const filterId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [collapseTick, setCollapseTick] = useState(0);
  const root = useMemo(() => groupNotes(notes), [notes]);
  const search = filter.trim().toLowerCase();

  // Auto-open ancestor folders when the selected note changes so the active note is always visible.
  useEffect(() => {
    if (!selectedPath || !treeRef.current) return;
    const ancestors = new Set(ancestorFolders(selectedPath));
    if (ancestors.size === 0) return;
    for (const details of treeRef.current.querySelectorAll<HTMLDetailsElement>("details[data-folder-path]")) {
      const folderPath = details.dataset.folderPath;
      if (folderPath && ancestors.has(folderPath)) details.open = true;
    }
  }, [selectedPath]);

  // Quick-focus search with `/` or Ctrl/Cmd+K when not typing in another field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable = target && (
        target.tagName === "INPUT"
        || target.tagName === "TEXTAREA"
        || target.tagName === "SELECT"
        || target.isContentEditable
      );
      const isCmdK = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k";
      const isSlash = !event.ctrlKey && !event.metaKey && !event.altKey && event.key === "/";
      if (!isCmdK && !(isSlash && !inEditable)) return;
      if (collapsed || !inputRef.current || inputRef.current.offsetParent === null) return;
      event.preventDefault();
      inputRef.current.focus();
      inputRef.current.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapsed]);

  const renderNote = ({ path }: NoteTreeEntryDTO, showFolder = false) => {
    const name = fileName(path).replace(/\.md$/, "");
    const separator = path.lastIndexOf("/");
    const folder = showFolder && separator !== -1 ? path.slice(0, separator) : "";
    const isSelected = selectedPath === path;
    return (
      <li key={path}>
        <button
          type="button"
          className={styles.noteButton}
          aria-label={folder ? `${name}, ${folder}` : undefined}
          aria-current={isSelected ? "true" : undefined}
          draggable
          onDragStart={event => {
            event.dataTransfer.setData(NOTE_PATH_MIME, path);
            event.dataTransfer.effectAllowed = "copy";
          }}
          onClick={event => {
            if (onOpenNewTab && (event.ctrlKey || event.metaKey)) onOpenNewTab(path);
            else onSelect(path);
            setExpanded(false);
          }}
          onMouseDown={event => { if (onOpenNewTab && event.button === 1) event.preventDefault(); }}
          onAuxClick={event => {
            if (!onOpenNewTab || event.button !== 1) return;
            event.preventDefault();
            onOpenNewTab(path);
            setExpanded(false);
          }}
        >
          <span className={styles.entryName}>
            <FiFileText className={styles.noteIcon} aria-hidden="true" />
            <span className={styles.entryLabel}>{showFolder ? highlightMatch(name, search) : name}</span>
          </span>
          {folder && <span className={styles.noteFolder}>{folder}</span>}
        </button>
      </li>
    );
  };

  const renderFolder = (folder: Folder, prefix = ""): ReactElement => (
    <ul className={styles.entries}>
      {[...folder.folders].map(([name, child]) => {
        const folderPath = prefix ? `${prefix}/${name}` : name;
        return (
          <li key={folderPath}>
            <details className={styles.folder} data-folder-path={folderPath}>
              <summary className={styles.folderSummary}>
                <FiChevronRight className={styles.chevron} aria-hidden="true" />
                <FiFolder className={styles.folderIcon} aria-hidden="true" />
                {name}
              </summary>
              {renderFolder(child, folderPath)}
            </details>
          </li>
        );
      })}
      {folder.notes.map(note => renderNote(note))}
    </ul>
  );

  const matches = search ? notes.filter(({ path }) => fileName(path).toLowerCase().includes(search)) : notes;

  return (
    <section
      className={styles.finder}
      data-expanded={expanded}
      data-collapsed={collapsed}
      aria-label="Vault notes"
    >
      <div className={styles.vaultHeader}>
        <div className={styles.vaultTitleGroup}>
          <FiBookOpen className={styles.vaultIcon} aria-hidden="true" />
          <h1 className={styles.vaultTitle}>Notes</h1>
          <span className={styles.vaultCount} title={`${notes.length} notes in vault`}>
            {notes.length}
          </span>
        </div>
        <div className={styles.vaultActions}>
          {!search && root.folders.size > 0 && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiChevronsUp aria-hidden="true" />}
              aria-label="Collapse all folders"
              title="Collapse all folders"
              onClick={() => setCollapseTick(tick => tick + 1)}
            />
          )}
          {onRefresh && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiRefreshCw className={isRefreshing ? styles.spinning : undefined} aria-hidden="true" />}
              aria-label="Refresh"
              title="Refresh vault"
              disabled={isRefreshing}
              onClick={onRefresh}
            />
          )}
        </div>
      </div>

      <button
        type="button"
        className={styles.explorerToggle}
        aria-expanded={expanded}
        aria-controls={filterId + "-panel"}
        onClick={() => setExpanded(!expanded)}
      >
        <span>Vault explorer</span>
        <MdExpandMore aria-hidden="true" />
      </button>

      <div id={filterId + "-panel"} className={styles.finderPanel}>
        <div className={styles.searchWrap}>
          <label htmlFor={filterId} className="visually-hidden">Filter notes</label>
          <FiSearch className={styles.searchIcon} aria-hidden="true" />
          <input
            ref={inputRef}
            id={filterId}
            type="search"
            className={styles.searchInput}
            placeholder="Filter notes…"
            value={filter}
            onChange={event => setFilter(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape") {
                setFilter("");
                event.currentTarget.blur();
              }
            }}
          />
          {filter ? (
            <button
              type="button"
              className={styles.searchClear}
              aria-label="Clear filter"
              onClick={() => {
                setFilter("");
                inputRef.current?.focus();
              }}
            >
              <FiX aria-hidden="true" />
            </button>
          ) : (
            <kbd className={styles.searchHint} aria-hidden="true">/</kbd>
          )}
        </div>

        {search && (
          <p className={styles.matchMeta}>
            {matches.length} {matches.length === 1 ? "match" : "matches"}
          </p>
        )}
        {truncated && <p className={styles.status}>Showing the first 5000 notes.</p>}

        <div ref={treeRef} key={collapseTick} className={styles.treeScroll}>
          {matches.length === 0 ? (
            <p className={styles.emptyTree}>{search ? "No matching notes." : "No notes in the vault."}</p>
          ) : search ? (
            <ul className={styles.entries}>{matches.map(note => renderNote(note, true))}</ul>
          ) : renderFolder(root)}
        </div>
      </div>
    </section>
  );
}
