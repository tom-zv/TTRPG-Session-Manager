import { createContext, memo, useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  FiArchive,
  FiBookmark,
  FiChevronRight,
  FiChevronsUp,
  FiFilePlus,
  FiFileText,
  FiFolder,
  FiFolderPlus,
  FiImage,
  FiMoreHorizontal,
  FiRefreshCw,
  FiSearch,
  FiTrash2,
  FiX,
} from "react-icons/fi";
import { MdExpandMore } from "react-icons/md";
import type { NoteSearchHitDTO, NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import type { FilledFields } from "shared/domain/notes/sessionFields.js";
import { listTemplates, type TemplateEntry } from "shared/domain/notes/noteTemplate.js";
import { validateFolderPath, validateNotePath } from "shared/domain/notes/vaultPath.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Button } from "src/components/Button/Button.js";
import { ActionMenu } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { useNote } from "../api/query/useNoteQueries.js";
import { useFolderDrop } from "../hooks/useFolderDrop.js";
import { useSessionFields } from "../hooks/useSessionFields.js";
import { NOTE_PATH_MIME } from "../services/noteDrag.js";
import { ancestorFolders, vaultFolders } from "../services/vaultFolders.js";
import { FieldGaps } from "./FieldGaps.js";
import { NoteReferences } from "./NoteReferences.js";
import { NoteSearch } from "./NoteSearch.js";
import { VAULT_MENU_LOOK, VaultCommandContext, VaultEntryRow, type VaultCommand, type VaultEntryKind } from "./VaultEntryRow.js";
import type { VaultRequest } from "./VaultMove.js";
import styles from "./Notes.module.css";

const SHOW_IMAGES_KEY = "ttrpg:notes:showImages";

type Folder = {
  notes: NoteTreeEntryDTO[];
  images: string[];
  folders: Map<string, Folder>;
};

const emptyFolder = (): Folder => ({ notes: [], images: [], folders: new Map() });

/** The tree of `folders`, which come sorted and set the order, with the notes and images in them. */
function groupEntries(folders: readonly string[], notes: NoteTreeEntryDTO[], images: readonly string[]): Folder {
  const root = emptyFolder();
  const folderAt = (path: string): Folder => {
    let folder = root;
    for (const segment of path ? path.split("/") : []) {
      let child = folder.folders.get(segment);
      if (!child) {
        child = emptyFolder();
        folder.folders.set(segment, child);
      }
      folder = child;
    }
    return folder;
  };
  for (const folder of folders) folderAt(folder);
  for (const note of notes) folderAt(folderOf(note.path)).notes.push(note);
  for (const image of images) folderAt(folderOf(image)).images.push(image);
  return root;
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const folderOf = (path: string | null) => (path?.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** The file name the GM typed, with `.md` added once when it is missing. */
function noteFileName(name: string): string {
  const trimmed = name.trim();
  return trimmed.endsWith(".md") ? trimmed : trimmed + ".md";
}

/** A template and the values its form had for it. */
export interface ChosenTemplate {
  path: string;
  fields: FilledFields;
}

interface NewEntryFormProps {
  what: "note" | "folder";
  folders: string[];
  initialFolder: string;
  templates?: TemplateEntry[];
  onCreate: (path: string, template?: ChosenTemplate) => Promise<void>;
  onClose: () => void;
}

/**
 * Names a new note or folder in an existing folder. The name stays in the field after a refusal (an existing
 * note, a missing folder) so the GM can correct it; creating never writes over an existing file.
 */
function NewEntryForm({ what, folders, initialFolder, templates, onCreate, onClose }: NewEntryFormProps) {
  const id = useId();
  const [folder, setFolder] = useState(initialFolder);
  const [name, setName] = useState("");
  const [templatePath, setTemplatePath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const template = useNote(templatePath || null, { enabled: templatePath !== "" });
  const fileName = name.trim() && (what === "note" ? noteFileName(name) : name.trim());
  const path = folder ? `${folder}/${fileName}` : fileName;

  const fields = useSessionFields(fileName ? template.data?.content ?? null : null, path);
  const isReading = templatePath !== "" && template.isFetching || fields.isLoading;

  /** Create was pressed before the template and its values were read. */
  const [isWanted, setIsWanted] = useState(false);

  const create = async () => {
    const invalid = what === "note" ? validateNotePath(path) : validateFolderPath(path);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    setPending(true);
    try {
      await onCreate(path, what === "note" && templatePath ? { path: templatePath, fields } : undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `The ${what} could not be created`);
      // It can have changed since it was read for this form.
      if (templatePath) void template.refetch();
    } finally {
      setPending(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!fileName || pending) return;
    if (isReading) setIsWanted(true);
    else void create();
  };
  const createNow = useStableCallback(() => void create());
  const hasGaps = fields.gaps.length > 0;
  useEffect(() => {
    if (!isWanted || isReading) return;
    setIsWanted(false);
    // A field that stays as written is told before the note is made.
    if (!hasGaps) createNow();
  }, [createNow, hasGaps, isReading, isWanted]);

  return (
    // Escape anywhere in the form cancels it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <form
      className={styles.newNoteForm}
      aria-label={what === "note" ? "New note" : "New folder"}
      onSubmit={submit}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <label className={styles.newNoteField} htmlFor={id + "-folder"}>
        <span>{what === "note" ? "Folder" : "Inside"}</span>
        <select
          id={id + "-folder"}
          value={folder}
          onChange={event => {
            setFolder(event.target.value);
            setIsWanted(false);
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
          placeholder={what === "note" ? "Session notes" : "Session 12"}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id + "-error" : undefined}
          onChange={event => {
            setName(event.target.value);
            setIsWanted(false);
            setError(null);
          }}
        />
      </label>
      {what === "note" && templates && templates.length > 0 && (
        <label className={styles.newNoteField} htmlFor={id + "-template"}>
          <span>Template</span>
          <select
            id={id + "-template"}
            value={templatePath}
            onChange={event => {
              setTemplatePath(event.target.value);
              setIsWanted(false);
              setError(null);
            }}
          >
            <option value="">None</option>
            {templates.map(entry => (
              <option key={entry.path} value={entry.path}>
                {entry.name} ({entry.folder})
              </option>
            ))}
          </select>
        </label>
      )}
      <FieldGaps fields={fields} />
      {fileName && <p className={styles.newNotePath}>Creates <code>{path}</code></p>}
      {error && <p id={id + "-error"} className={styles.newNoteError} role="alert">{error}</p>}
      <div className={styles.newNoteActions}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" size="sm" loading={pending || isWanted} disabled={!fileName}>Create</Button>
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

/** Read by the rows themselves, which are memoized through the whole tree. */
const SessionNoteContext = createContext<string | null>(null);

type NoteEntryProps = {
  path: string;
  isSelected: boolean;
  onOpen: (path: string, inNewTab: boolean) => void;
  /** In filter results: names the note's folder and marks the matched text. */
  search?: string;
};

const NoteEntry = memo(function NoteEntry({ path, isSelected, onOpen, search }: NoteEntryProps) {
  const isSessionNote = useContext(SessionNoteContext) === path;
  const name = fileName(path).replace(/\.md$/, "");
  const separator = path.lastIndexOf("/");
  const folder = search !== undefined && separator !== -1 ? path.slice(0, separator) : "";
  return (
    <li>
      <VaultEntryRow path={path} kind="note">{row => <button
        type="button"
        className={styles.noteButton}
        aria-label={folder ? `${name}, ${folder}` : undefined}
        aria-current={isSelected ? "true" : undefined}
        aria-description={isSessionNote ? "This session's note" : undefined}
        title={isSessionNote ? "This session's note" : undefined}
        draggable
        {...row}
        onDragStart={event => {
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData(NOTE_PATH_MIME, path);
          row.onDragStart?.(event);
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
          {isSessionNote
            ? <FiBookmark className={styles.noteIcon} aria-hidden="true" />
            : <FiFileText className={styles.noteIcon} aria-hidden="true" />}
          <span className={styles.entryLabel}>{search !== undefined ? highlightMatch(name, search) : name}</span>
        </span>
        {folder && <span className={styles.noteFolder}>{folder}</span>}
      </button>}</VaultEntryRow>
    </li>
  );
});

/** An image has nothing to open here, so a click offers what can be done with it. */
const ImageEntry = memo(function ImageEntry({ path, search }: Pick<NoteEntryProps, "path" | "search">) {
  const name = fileName(path);
  const folder = search === undefined ? "" : folderOf(path);
  return (
    <li>
      <VaultEntryRow path={path} kind="image">{row => (
        <button
          type="button"
          className={styles.noteButton}
          aria-label={`${name}, image${folder && `, ${folder}`}`}
          aria-haspopup="menu"
          {...row}
          onClick={event => row.onContextMenu?.(event)}
        >
          <span className={styles.entryName}>
            <FiImage className={styles.noteIcon} aria-hidden="true" />
            <span className={styles.entryLabel}>{search === undefined ? name : highlightMatch(name, search)}</span>
          </span>
          {folder && <span className={styles.noteFolder}>{folder}</span>}
        </button>
      )}</VaultEntryRow>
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
            <VaultEntryRow path={folderPath} kind="folder">{row => (
              <details className={styles.folder} data-folder-path={folderPath}>
                <summary className={styles.folderSummary} {...row}>
                  <FiChevronRight className={styles.chevron} aria-hidden="true" />
                  <FiFolder className={styles.folderIcon} aria-hidden="true" />
                  {name}
                </summary>
                <FolderEntries folder={child} selectedPath={selectedPath} onOpen={onOpen} prefix={folderPath} />
              </details>
            )}</VaultEntryRow>
          </li>
        );
      })}
      {folder.notes.map(({ path }) => (
        <NoteEntry key={path} path={path} isSelected={path === selectedPath} onOpen={onOpen} />
      ))}
      {folder.images.map(path => <ImageEntry key={path} path={path} />)}
    </ul>
  );
});

/** What the panel under the header shows; a form keeps the folder it was opened for. */
type TreePanel = { kind: "files" | "find" | "references" } | { kind: "create"; what: "note" | "folder"; folder: string };
const FILES: TreePanel = { kind: "files" };

function readShowImages(): boolean {
  try {
    return localStorage.getItem(SHOW_IMAGES_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The row that takes the focus once `path` and what is in it are gone: the next one in view, or the
 * one before when it was the last.
 */
function rowAfter(tree: HTMLElement | null, path: string): string | null {
  const paths = [...tree?.querySelectorAll<HTMLElement>("[data-entry-path]") ?? []]
    // A folder's own row stays in view while the folder is closed.
    .filter(row => !(row.tagName === "SUMMARY" ? row.parentElement?.parentElement : row)?.closest("details:not([open])"))
    .map(row => row.dataset.entryPath!);
  const index = paths.indexOf(path);
  return paths.slice(index + 1).find(next => !next.startsWith(`${path}/`)) ?? paths[index - 1] ?? null;
}

/** What the header's More menu opens. */
export type VaultView = "trash" | "images" | "backups";

type NoteTreeProps = {
  notes: NoteTreeEntryDTO[];
  /** Every folder, empty ones too; those of the notes are known anyway. */
  listedFolders?: string[];
  images?: string[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onOpenNewTab: (path: string) => void;
  truncated: boolean;
  collapsed?: boolean;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** Creates the note at `path` and opens it; rejects with the reason it was not created. */
  onCreateNote?: (path: string, template?: ChosenTemplate) => Promise<void>;
  /** Makes a folder; rejects with the reason it was not made. */
  onCreateFolder?: (path: string) => Promise<void>;
  /** Copies a note and answers the copy's path. */
  onDuplicateNote?: (path: string) => Promise<string>;
  /** Makes a note the one the session log goes into, or tells why it cannot. */
  onUseForSession?: (path: string) => string | null;
  /** That note, which its row is marked as. */
  sessionNotePath?: string | null;
  /** Asks to rename, move or remove an entry. `next` is the row to focus when it is gone. */
  onMoveEntry?: (request: VaultRequest, next?: string | null) => void;
  /** An entry to bring into view and focus once the tree lists it; a new object each time. */
  focusEntry?: { path: string } | null;
  /** Shows Find, which searches the text of the saved notes. */
  onOpenSearchHit?: (hit: NoteSearchHitDTO, inNewTab?: boolean) => void;
  searchEnabled?: boolean;
  /** Shows References, which lists links to the open note and broken links, for this vault. */
  vaultId?: string | null;
  /** Shows the More menu. */
  onOpenView?: (view: VaultView) => void;
  moreButtonRef?: RefObject<HTMLButtonElement | null>;
};

export function NoteTree({
  notes,
  listedFolders,
  images = [],
  selectedPath,
  onSelect,
  onOpenNewTab,
  truncated,
  collapsed = false,
  onRefresh,
  isRefreshing = false,
  onCreateNote,
  onCreateFolder,
  onDuplicateNote,
  onUseForSession,
  sessionNotePath = null,
  onMoveEntry,
  focusEntry = null,
  onOpenSearchHit,
  searchEnabled = true,
  vaultId = null,
  onOpenView,
  moreButtonRef,
}: NoteTreeProps) {
  const filterId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [collapseTick, setCollapseTick] = useState(0);
  const [panel, setPanel] = useState<TreePanel>(FILES);
  const [showImages, setShowImages] = useState(readShowImages);
  /** The row to focus once it is there: one just made, or one asked for from outside. */
  const [awaited, setAwaited] = useState<string | null>(null);
  const [asked, setAsked] = useState(focusEntry);
  if (asked !== focusEntry) {
    setAsked(focusEntry);
    if (focusEntry) setAwaited(focusEntry.path);
  }
  const [notice, setNotice] = useState<string | null>(null);
  const newNoteButtonRef = useRef<HTMLButtonElement>(null);
  const newFolderButtonRef = useRef<HTMLButtonElement>(null);
  const findButtonRef = useRef<HTMLButtonElement>(null);
  const referencesButtonRef = useRef<HTMLButtonElement>(null);
  const folders = useMemo(() => vaultFolders(notes, listedFolders), [listedFolders, notes]);
  const templates = useMemo(() => listTemplates(notes.map(note => note.path)), [notes]);
  const shownImages = useMemo(() => (showImages ? images : []), [images, showImages]);
  const root = useMemo(() => groupEntries(folders, notes, shownImages), [folders, notes, shownImages]);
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

  useEffect(() => {
    try {
      localStorage.setItem(SHOW_IMAGES_KEY, showImages ? "1" : "0");
    } catch {
      // The switch still works for this visit.
    }
  }, [showImages]);

  useEffect(() => {
    if (awaited === null || !treeRef.current) return;
    const row = treeRef.current.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(awaited)}"]`);
    if (!row) return;
    const ancestors = new Set(ancestorFolders(awaited));
    for (const details of treeRef.current.querySelectorAll<HTMLDetailsElement>("details[data-folder-path]")) {
      if (ancestors.has(details.dataset.folderPath!)) details.open = true;
    }
    // A dialog that is just closing gives the focus back first.
    const timer = window.setTimeout(() => {
      row.focus();
      setAwaited(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [awaited, root, panel, search]);

  const openForm = (what: "note" | "folder", folder = folders.includes(selectedFolder) ? selectedFolder : "") => {
    setPanel({ kind: "create", what, folder });
    setExpanded(true);
  };
  const toggleForm = (what: "note" | "folder") => {
    if (panel.kind === "create" && panel.what === what) setPanel(FILES);
    else openForm(what);
  };
  const togglePanel = (kind: "find" | "references") => {
    setPanel(current => (current.kind === kind ? FILES : { kind }));
    setExpanded(true);
  };

  const openNote = useStableCallback((path: string, inNewTab: boolean) => {
    if (inNewTab) onOpenNewTab(path);
    else onSelect(path);
    setExpanded(false);
  });

  const runCommand = useStableCallback((command: VaultCommand, path: string, kind: VaultEntryKind) => {
    setNotice(null);
    switch (command) {
      case "open": return openNote(path, false);
      case "open-new-tab": return openNote(path, true);
      case "new-note": return openForm("note", path);
      case "new-folder": return openForm("folder", path);
      case "duplicate":
        return void onDuplicateNote?.(path).then(setAwaited, (error: unknown) =>
          setNotice(error instanceof Error ? error.message : "The note could not be duplicated"));
      case "session": return setNotice(onUseForSession?.(path) ?? null);
      case "trash": return onMoveEntry?.({ how: "trash", sources: [path] }, rowAfter(treeRef.current, path));
      default: onMoveEntry?.({ source: path, isFolder: kind === "folder", how: command });
    }
  });
  const folderDrop = useFolderDrop((source, folder) => onMoveEntry?.({ source, isFolder: folders.includes(source), how: "move", folder }));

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
          if (panel.kind !== "files") {
            setPanel(FILES);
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
              action: () => togglePanel("find"),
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
              action: () => toggleForm("note"),
            },
          ]
        : []),
    ],
  });

  const matches = search ? notes.filter(({ path }) => fileName(path).toLowerCase().includes(search)) : notes;
  const matchingImages = search ? shownImages.filter(path => fileName(path).toLowerCase().includes(search)) : [];

  return (
    <section
      className={styles.finder}
      data-expanded={expanded}
      data-collapsed={collapsed}
      aria-label="Vault notes"
    >
      <div className={styles.vaultHeader}>
        <div className={styles.vaultTitleGroup}>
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
              aria-expanded={panel.kind === "create" && panel.what === "note"}
              aria-keyshortcuts="n"
              title="New note (n)"
              onClick={() => toggleForm("note")}
            />
          )}
          {onCreateFolder && (
            <Button
              ref={newFolderButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiFolderPlus aria-hidden="true" />}
              aria-label="New folder…"
              aria-expanded={panel.kind === "create" && panel.what === "folder"}
              title="New folder"
              onClick={() => toggleForm("folder")}
            />
          )}
          {panel.kind === "files" && !search && root.folders.size > 0 && (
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
          {onOpenView && (
            <ActionMenu
              label="More"
              icon={<FiMoreHorizontal aria-hidden="true" />}
              triggerRef={moreButtonRef}
              triggerClassName="btn btn-ghost btn-sm btn-icon"
              floating
              look={VAULT_MENU_LOOK}
              items={[
                { label: "Trash", icon: <FiTrash2 />, onSelect: () => onOpenView("trash") },
                { label: "Images", icon: <FiImage />, onSelect: () => onOpenView("images") },
                { label: "Vault backups", icon: <FiArchive />, onSelect: () => onOpenView("backups") },
              ]}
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
        {onOpenSearchHit && (
          <div className={styles.panelSwitch} role="group" aria-label="What the explorer shows">
            <Button
              variant="ghost"
              size="sm"
              className={styles.panelChoice}
              aria-pressed={panel.kind === "files" || panel.kind === "create"}
              title="Files of the vault"
              onClick={() => setPanel(FILES)}
            >
              Files
            </Button>
            <Button
              ref={findButtonRef}
              variant="ghost"
              size="sm"
              className={styles.panelChoice}
              aria-label="Find in notes"
              aria-pressed={panel.kind === "find"}
              aria-keyshortcuts="Shift+F"
              title="Find in notes (Shift+F)"
              onClick={() => togglePanel("find")}
            >
              Find
            </Button>
            {vaultId && (
              <Button
                ref={referencesButtonRef}
                variant="ghost"
                size="sm"
                className={styles.panelChoice}
                aria-pressed={panel.kind === "references"}
                title="References: links to this note and broken links"
                onClick={() => togglePanel("references")}
              >
                References
              </Button>
            )}
          </div>
        )}
        {panel.kind === "create" && onCreateNote && (
          <NewEntryForm
            // Opened again for another folder, the form starts over.
            key={`${panel.what} ${panel.folder}`}
            what={panel.what}
            folders={folders}
            initialFolder={panel.folder}
            templates={panel.what === "note" ? templates : undefined}
            onCreate={async (path, template) => {
              if (panel.what === "folder") {
                await onCreateFolder?.(path);
                setPanel(FILES);
                setAwaited(path);
                return;
              }
              await onCreateNote(path, template);
              setPanel(FILES);
              setExpanded(false);
            }}
            onClose={() => {
              setPanel(FILES);
              (panel.what === "note" ? newNoteButtonRef : newFolderButtonRef).current?.focus();
            }}
          />
        )}
        {panel.kind === "references" && vaultId && onOpenSearchHit ? (
          <NoteReferences
            vaultId={vaultId}
            currentPath={selectedPath}
            enabled={searchEnabled}
            onOpenHit={onOpenSearchHit}
            onRefresh={onRefresh}
            onClose={() => {
              setPanel(FILES);
              referencesButtonRef.current?.focus();
            }}
          />
        ) : panel.kind === "find" && onOpenSearchHit ? (
          <NoteSearch
            enabled={searchEnabled}
            onOpenHit={onOpenSearchHit}
            onClose={() => {
              setPanel(FILES);
              findButtonRef.current?.focus();
            }}
          />
        ) : (
          <>
            <div className={styles.filterRow}>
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
              {onMoveEntry && (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className={styles.imagesSwitch}
                  icon={<FiImage aria-hidden="true" />}
                  aria-label="Show images"
                  aria-pressed={showImages}
                  title={showImages ? "Hide images" : "Show images"}
                  onClick={() => setShowImages(value => !value)}
                />
              )}
            </div>

            {search && (
              <p className={styles.matchMeta}>
                {matches.length + matchingImages.length} {matches.length + matchingImages.length === 1 ? "match" : "matches"}
              </p>
            )}
            {truncated && <p className={styles.status}>Showing the first 5000 notes.</p>}

            {notice && <p className={styles.newNoteError} role="alert">{notice}</p>}

            <SessionNoteContext.Provider value={sessionNotePath}>
              <VaultCommandContext.Provider value={onMoveEntry ? runCommand : null}>
                <div ref={treeRef} key={collapseTick} className={styles.treeScroll} {...folderDrop}>
                  {(search ? matches.length + matchingImages.length === 0 : folders.length + notes.length + shownImages.length === 0) ? (
                    <p className={styles.emptyTree}>{search ? "No matching notes." : "No notes in the vault."}</p>
                  ) : search ? (
                    <ul className={styles.entries}>
                      {matches.map(({ path }) => (
                        <NoteEntry key={path} path={path} isSelected={path === selectedPath} onOpen={openNote} search={search} />
                      ))}
                      {matchingImages.map(path => <ImageEntry key={path} path={path} search={search} />)}
                    </ul>
                  ) : <FolderEntries folder={root} selectedPath={selectedPath} onOpen={openNote} />}
                </div>
              </VaultCommandContext.Provider>
            </SessionNoteContext.Provider>
          </>
        )}
      </div>
    </section>
  );
}
