import { memo, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import {
  FiArchive,
  FiBookOpen,
  FiChevronRight,
  FiChevronsUp,
  FiFilePlus,
  FiFileText,
  FiFolder,
  FiLink,
  FiRefreshCw,
  FiSearch,
  FiX,
} from "react-icons/fi";
import { LuTextSearch } from "react-icons/lu";
import { MdExpandMore } from "react-icons/md";
import type { NoteSearchHitDTO, NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Button } from "src/components/Button/Button.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { NOTE_PATH_MIME } from "../services/noteDrag.js";
import { ancestorFolders, vaultFolders } from "../services/vaultFolders.js";
import { NoteReferences } from "./NoteReferences.js";
import { NoteSearch } from "./NoteSearch.js";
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

const folderOf = (path: string | null) => (path?.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** The file name the GM typed, with `.md` added once when it is missing. */
function noteFileName(name: string): string {
  const trimmed = name.trim();
  return trimmed.endsWith(".md") ? trimmed : trimmed + ".md";
}

interface NewNoteFormProps {
  folders: string[];
  initialFolder: string;
  onCreate: (path: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Names a new note in an existing folder. The name stays in the field after a refusal (an existing
 * note, a missing folder) so the GM can correct it; creating never writes over an existing file.
 */
function NewNoteForm({ folders, initialFolder, onCreate, onClose }: NewNoteFormProps) {
  const id = useId();
  const [folder, setFolder] = useState(initialFolder);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const fileName = name.trim() ? noteFileName(name) : "";
  const path = folder ? `${folder}/${fileName}` : fileName;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!fileName || pending) return;
    const invalid = validateNotePath(path);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    setPending(true);
    try {
      await onCreate(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The note could not be created");
    } finally {
      setPending(false);
    }
  };

  return (
    // Escape anywhere in the form cancels it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <form
      className={styles.newNoteForm}
      aria-label="New note"
      onSubmit={event => void submit(event)}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <label className={styles.newNoteField} htmlFor={id + "-folder"}>
        <span>Folder</span>
        <select
          id={id + "-folder"}
          value={folder}
          onChange={event => {
            setFolder(event.target.value);
            setError(null);
          }}
        >
          <option value="">Vault root</option>
          {folders.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
      <label className={styles.newNoteField} htmlFor={id + "-name"}>
        <span>Name</span>
        <input
          id={id + "-name"}
          type="text"
          // The form opens on request, ready for the name.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="Session notes"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id + "-error" : undefined}
          onChange={event => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </label>
      {fileName && <p className={styles.newNotePath}>Creates <code>{path}</code></p>}
      {error && <p id={id + "-error"} className={styles.newNoteError} role="alert">{error}</p>}
      <div className={styles.newNoteActions}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" size="sm" loading={pending} disabled={!fileName}>Create</Button>
      </div>
    </form>
  );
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

type NoteEntryProps = {
  path: string;
  isSelected: boolean;
  onOpen: (path: string, inNewTab: boolean) => void;
  /** In filter results: names the note's folder and marks the matched text. */
  search?: string;
};

const NoteEntry = memo(function NoteEntry({ path, isSelected, onOpen, search }: NoteEntryProps) {
  const name = fileName(path).replace(/\.md$/, "");
  const separator = path.lastIndexOf("/");
  const folder = search !== undefined && separator !== -1 ? path.slice(0, separator) : "";
  return (
    <li>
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
        onClick={event => onOpen(path, event.ctrlKey || event.metaKey)}
        onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
        onAuxClick={event => {
          if (event.button !== 1) return;
          event.preventDefault();
          onOpen(path, true);
        }}
      >
        <span className={styles.entryName}>
          <FiFileText className={styles.noteIcon} aria-hidden="true" />
          <span className={styles.entryLabel}>{search !== undefined ? highlightMatch(name, search) : name}</span>
        </span>
        {folder && <span className={styles.noteFolder}>{folder}</span>}
      </button>
    </li>
  );
});

type FolderEntriesProps = Pick<NoteEntryProps, "onOpen"> & {
  folder: Folder;
  selectedPath: string | null;
  prefix?: string;
};

// The whole vault renders here, closed folders included, and Notes stays mounted while hidden: memoized,
// so the app's URL changes leave it alone.
const FolderEntries = memo(function FolderEntries({ folder, selectedPath, onOpen, prefix = "" }: FolderEntriesProps) {
  return (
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
              <FolderEntries folder={child} selectedPath={selectedPath} onOpen={onOpen} prefix={folderPath} />
            </details>
          </li>
        );
      })}
      {folder.notes.map(({ path }) => (
        <NoteEntry key={path} path={path} isSelected={path === selectedPath} onOpen={onOpen} />
      ))}
    </ul>
  );
});

type NoteTreeProps = {
  notes: NoteTreeEntryDTO[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onOpenNewTab: (path: string) => void;
  truncated: boolean;
  collapsed?: boolean;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** Creates the note at `path` and opens it; rejects with the reason it was not created. */
  onCreateNote?: (path: string) => Promise<void>;
  /** Shows Find, which searches the text of the saved notes. */
  onOpenSearchHit?: (hit: NoteSearchHitDTO) => void;
  searchEnabled?: boolean;
  /** Shows References, which lists links to the open note and broken links, for this vault. */
  vaultId?: string | null;
  /** Shows the Vault backups button. */
  onOpenBackups?: () => void;
  backupsButtonRef?: Ref<HTMLButtonElement>;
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
  onCreateNote,
  onOpenSearchHit,
  searchEnabled = true,
  vaultId = null,
  onOpenBackups,
  backupsButtonRef,
}: NoteTreeProps) {
  const filterId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [collapseTick, setCollapseTick] = useState(0);
  const [panel, setPanel] = useState<"files" | "create" | "find" | "references">("files");
  const newNoteButtonRef = useRef<HTMLButtonElement>(null);
  const findButtonRef = useRef<HTMLButtonElement>(null);
  const referencesButtonRef = useRef<HTMLButtonElement>(null);
  const root = useMemo(() => groupNotes(notes), [notes]);
  const folders = useMemo(() => vaultFolders(notes), [notes]);
  const selectedFolder = folderOf(selectedPath);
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

  // Quick-focus search with `/` or Ctrl/Cmd+K, plus `n` (new note) and `Shift+F` (find in notes).
  useKeyboardShortcuts({
    id: "notes-tree",
    title: "Notes",
    priority: 12,
    enabled: searchEnabled && !collapsed,
    shortcuts: [
      {
        id: "notes-filter",
        bindings: [{ key: "/" }],
        label: "Filter notes",
        section: "view",
        action: () => {
          if (panel !== "files") {
            setPanel("files");
            window.setTimeout(() => {
              inputRef.current?.focus();
              inputRef.current?.select();
            }, 0);
            return;
          }
          if (!inputRef.current || inputRef.current.offsetParent === null) return false;
          inputRef.current.focus();
          inputRef.current.select();
        },
      },
      ...(onOpenSearchHit
        ? [
            {
              id: "notes-find-in-vault",
              bindings: [{ key: "f", shift: true }],
              label: "Find in notes",
              section: "view" as const,
              action: () => {
                setPanel(current => (current === "find" ? "files" : "find"));
                setExpanded(true);
              },
            },
          ]
        : []),
      ...(onCreateNote
        ? [
            {
              id: "notes-new-note",
              bindings: [{ key: "n" }],
              label: "New note",
              section: "view" as const,
              action: () => {
                setPanel(current => (current === "create" ? "files" : "create"));
                setExpanded(true);
              },
            },
          ]
        : []),
    ],
  });

  const openNote = useStableCallback((path: string, inNewTab: boolean) => {
    if (inNewTab) onOpenNewTab(path);
    else onSelect(path);
    setExpanded(false);
  });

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
          {onCreateNote && (
            <Button
              ref={newNoteButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiFilePlus aria-hidden="true" />}
              aria-label="New note…"
              aria-expanded={panel === "create"}
              aria-keyshortcuts="n"
              title="New note (n)"
              onClick={() => {
                setPanel(current => (current === "create" ? "files" : "create"));
                setExpanded(true);
              }}
            />
          )}
          {onOpenSearchHit && (
            <Button
              ref={findButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<LuTextSearch aria-hidden="true" />}
              aria-label="Find in notes"
              aria-pressed={panel === "find"}
              aria-keyshortcuts="Shift+F"
              title="Find in notes (Shift+F)"
              onClick={() => {
                setPanel(current => (current === "find" ? "files" : "find"));
                setExpanded(true);
              }}
            />
          )}
          {vaultId && onOpenSearchHit && (
            <Button
              ref={referencesButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiLink aria-hidden="true" />}
              aria-label="References"
              aria-pressed={panel === "references"}
              title="References: links to this note and broken links"
              onClick={() => {
                setPanel(current => (current === "references" ? "files" : "references"));
                setExpanded(true);
              }}
            />
          )}
          {onOpenBackups && (
            <Button
              ref={backupsButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiArchive aria-hidden="true" />}
              aria-label="Vault backups"
              aria-haspopup="dialog"
              title="Vault backups"
              onClick={onOpenBackups}
            />
          )}
          {panel === "files" && !search && root.folders.size > 0 && (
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
        {panel === "create" && onCreateNote && (
          <NewNoteForm
            folders={folders}
            initialFolder={folders.includes(selectedFolder) ? selectedFolder : ""}
            onCreate={async path => {
              await onCreateNote(path);
              setPanel("files");
              setExpanded(false);
            }}
            onClose={() => {
              setPanel("files");
              newNoteButtonRef.current?.focus();
            }}
          />
        )}
        {panel === "references" && vaultId && onOpenSearchHit ? (
          <NoteReferences
            vaultId={vaultId}
            currentPath={selectedPath}
            enabled={searchEnabled}
            onOpenHit={onOpenSearchHit}
            onRefresh={onRefresh}
            onClose={() => {
              setPanel("files");
              referencesButtonRef.current?.focus();
            }}
          />
        ) : panel === "find" && onOpenSearchHit ? (
          <NoteSearch
            enabled={searchEnabled}
            onOpenHit={onOpenSearchHit}
            onClose={() => {
              setPanel("files");
              findButtonRef.current?.focus();
            }}
          />
        ) : (
          <>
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
                <ul className={styles.entries}>
                  {matches.map(({ path }) => (
                    <NoteEntry key={path} path={path} isSelected={path === selectedPath} onOpen={openNote} search={search} />
                  ))}
                </ul>
              ) : <FolderEntries folder={root} selectedPath={selectedPath} onOpen={openNote} />}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
