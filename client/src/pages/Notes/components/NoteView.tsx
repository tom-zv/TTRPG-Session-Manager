import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import {
  FiAlertTriangle,
  FiBookOpen,
  FiChevronRight,
  FiClock,
  FiColumns,
  FiCompass,
  FiEdit3,
  FiFileText,
  FiList,
  FiPlus,
  FiSidebar,
  FiZap,
} from "react-icons/fi";
import { useLocation } from "react-router-dom";
import { formatActionMarker, formatLinkCloseMarker } from "shared/domain/notes/actionMarker.js";
import { listHeadings, scanActions, type FoundAction, type MarkerProblem } from "shared/domain/notes/actionScanner.js";
import type { NoteAction } from "shared/domain/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { useNote } from "../api/query/useNoteQueries.js";
import { isNoteDraftDirty } from "../hooks/useNoteDraft.js";
import { useNoteEdits, type EditStatus } from "../hooks/useNoteEdits.js";
import { startNoteEdit, type ActionEditFailure, type NoteEditSession, type NoteTabSessionControl } from "../services/noteTabSession.js";
import { ActionDialog } from "./ActionDialog/ActionDialog.js";
import { NoteEditor } from "./NoteEditor/NoteEditor.js";
import styles from "./Notes.module.css";
import { getTopActionOffset, NoteMarkdown } from "./NoteMarkdown/NoteMarkdown.js";

interface NoteViewProps {
  path: string | null;
  notePaths: string[];
  assetPaths: string[];
  recentPaths?: string[];
  onSelectNote?: (path: string) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  /** Whether this tab is visible in its pane. */
  isVisible?: boolean;
  /** Told when the editor starts or stops holding changes that are not saved. */
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
  tabSession?: NoteTabSessionControl;
}

/** An open action dialog, with the note version its offset or target was read from. */
type DialogState = { path: string; hash: string } & (
  | { offset: number }
  | { target: FoundAction | MarkerProblem }
);

/** A link's own label is optional: its phrase is the label when it has none. */
function dialogAction(target: FoundAction, content: string): { initial: NoteAction; labelOptional: boolean } {
  if (!target.wrapped) return { initial: target.action, labelOptional: false };
  const phrase = content.slice(target.wrapped.start, target.wrapped.end).trim();
  const label = target.action.label === phrase ? "" : target.action.label;
  return { initial: { ...target.action, label }, labelOptional: true };
}

function cleanHeadingLabel(raw: string): string {
  return raw
    .replace(/%%ttrpg[\s\S]*?%%/g, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();
}

const noteTitleOf = (notePath: string) => notePath.split("/").at(-1)?.replace(/\.md$/, "") ?? notePath;
const noteFolderOf = (notePath: string) => (notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "");
const READER_COLUMNS_KEY = "ttrpg:notes:readerColumns";
// Keep this in sync with the note-reader container queries.
const READER_COLUMNS_MIN_REM = 58;

export function NoteView({
  path,
  notePaths,
  assetPaths,
  recentPaths = [],
  onSelectNote,
  sidebarCollapsed = false,
  onToggleSidebar,
  isVisible = true,
  onUnsavedChange,
  tabSession,
}: NoteViewProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const isActive = useLocation().pathname === "/notes" && isVisible;
  const [localEdit, setLocalEdit] = useState<NoteEditSession | null>(null);
  const editSession = tabSession ? tabSession.state.edit : localEdit;
  const updateEdit = tabSession?.updateEdit ?? setLocalEdit;
  const currentEdit = editSession?.path === path ? editSession : null;
  if (localEdit && !currentEdit) setLocalEdit(null);
  const unsaved = currentEdit !== null && isNoteDraftDirty(currentEdit.draft);
  const [localOutlineOpen, setLocalOutlineOpen] = useState(true);
  const outlineOpen = tabSession?.state.outlineOpen ?? localOutlineOpen;
  const toggleOutline = tabSession?.toggleOutline ?? (() => setLocalOutlineOpen(open => !open));
  const [twoColumns, setTwoColumns] = useState(() => {
    try {
      return localStorage.getItem(READER_COLUMNS_KEY) === "2";
    } catch {
      return false;
    }
  });
  const [readerIsWide, setReaderIsWide] = useState(true);
  const observeBody = useCallback((body: HTMLDivElement | null) => {
    bodyRef.current = body;
    if (!body || typeof ResizeObserver === "undefined") return;
    // The header is outside the query container. Measure the same content box for its toggle.
    const observer = new ResizeObserver(([entry]) => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      setReaderIsWide(entry.contentRect.width >= READER_COLUMNS_MIN_REM * rem);
    });
    observer.observe(body);
    return () => {
      observer.disconnect();
      bodyRef.current = null;
    };
  }, []);

  const toggleColumns = () => {
    const next = !twoColumns;
    setTwoColumns(next);
    try {
      localStorage.setItem(READER_COLUMNS_KEY, next ? "2" : "1");
    } catch {
      // The toggle still works for this reader when storage is unavailable.
    }
  };
  // A draft with changes keeps its own text: activating the page or Refresh does not read the note.
  const note = useNote(path, { enabled: isActive && !unsaved });
  const queryClient = useQueryClient();
  const editable = useAuth().currentUser?.isGm === true;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [localFailure, setLocalFailure] = useState<ActionEditFailure | null>(null);
  const failure = tabSession ? tabSession.state.failure : localFailure;
  const setFailure = tabSession?.updateFailure ?? setLocalFailure;
  const edits = useNoteEdits(dialog?.path ?? path, dialog?.hash ?? note.data?.hash);

  const editId = currentEdit?.id;
  const updateCurrentEdit = useCallback((update: SetStateAction<NoteEditSession>) => {
    updateEdit(current => current && current.id === editId
      ? (typeof update === "function" ? update(current) : update)
      : current);
  }, [editId, updateEdit]);
  const closeEditor = () => {
    updateEdit(current => current?.id === editId ? null : current);
    if (bodyRef.current?.contains(document.activeElement)) titleRef.current?.focus();
  };

  useLayoutEffect(() => onUnsavedChange?.(unsaved), [onUnsavedChange, unsaved]);
  useLayoutEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

  const readerPosition = tabSession?.reader;
  const hasNote = note.data !== undefined;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (isActive && hasNote && !editId && body) readerPosition?.restore(body);
  }, [editId, hasNote, isActive, path, readerPosition]);

  // Leaving the note closes its dialog: it must not float over another note or page.
  if (dialog && (!isActive || dialog.path !== path)) setDialog(null);

  const open = (at: { offset: number } | { target: FoundAction | MarkerProblem }) => {
    if (note.data) setDialog({ path: note.data.path, hash: note.data.hash, ...at });
  };

  const report = (notePath: string, status: EditStatus, action?: NoteAction, isLink = false) => {
    if (!status.error) return;
    const unsavedMarker = action && (isLink ? formatLinkCloseMarker : formatActionMarker)(action);
    setFailure({ path: notePath, error: status.error, unsaved: unsavedMarker });
  };

  const save = async (action: NoteAction) => {
    if (!dialog) return;
    setDialog(null);
    setFailure(null);
    const status = "offset" in dialog
      ? await edits.addBlockAt(dialog.offset, action)
      : await edits.edit(dialog.target, action);
    const isLink = "target" in dialog && "form" in dialog.target && dialog.target.form === "link";
    report(dialog.path, status, action, isLink);
  };

  const remove = async (target: FoundAction | MarkerProblem) => {
    if (!note.data) return;
    const notePath = note.data.path;
    setFailure(null);
    report(notePath, await edits.remove(target));
  };

  const reload = async (notePath: string) => {
    try {
      await queryClient.refetchQueries({ queryKey: NOTE_KEYS.note(notePath), exact: true }, { throwOnError: true });
      setFailure(null);
    } catch (error) {
      // The note cannot be read (renamed, for example): keep the bar, now with a way to dismiss it.
      const reason = error instanceof Error ? error.message : "The note could not be reloaded";
      setFailure(current => current && { ...current, error: reason });
    }
  };

  const editing = dialog && "target" in dialog && "form" in dialog.target && note.data
    ? dialogAction(dialog.target, note.data.content)
    : null;

  const noteMeta = useMemo(() => {
    if (!note.data) return { headings: [], actionCount: 0, minLevel: 1 };
    const headings = listHeadings(note.data.content)
      .map(heading => ({ ...heading, label: cleanHeadingLabel(heading.text) }))
      .filter(heading => heading.label.length > 0);
    const minLevel = headings.reduce((min, heading) => Math.min(min, heading.level), 6);
    const actionCount = scanActions(note.data.content).actions.length;
    return { headings, actionCount, minLevel };
  }, [note.data]);

  const rootNotes = useMemo(
    () => notePaths.filter(notePath => !notePath.includes("/")).slice(0, 6),
    [notePaths],
  );

  const isReading = !currentEdit && Boolean(note.data) && !note.isError;
  const showColumnsToggle = isReading && readerIsWide;
  const showOutlineToggle = isReading && noteMeta.headings.length >= 2;
  const showOutline = showOutlineToggle && outlineOpen;

  const scrollToHeading = (line: number) => {
    const target = bodyRef.current?.querySelector<HTMLElement>(`[data-heading-line="${line}"]`);
    target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  const breadcrumbs = path && path.includes("/") ? path.slice(0, path.lastIndexOf("/")).split("/") : [];

  return (
    <section className={styles.reader} aria-label="Selected note">
      {failure && (
        <div role="alert" className={styles.failureBanner}>
          <FiAlertTriangle className={styles.failureIcon} aria-hidden="true" />
          <div className={styles.failureContent}>
            <p className={styles.failureMessage}>
              {failure.error === "changed"
                ? "Note changed on disk. Your change was not saved."
                : "Your change was not saved: " + failure.error}
              {failure.path !== path && ` (${failure.path})`}
            </p>
            {failure.unsaved && (
              <p className={styles.failureMarker}>
                Unsaved action: <code>{failure.unsaved}</code>
              </p>
            )}
          </div>
          <div className={styles.failureActions}>
            {failure.error === "changed" ? (
              <Button size="sm" onClick={() => void reload(failure.path)}>Reload</Button>
            ) : (
              <Button size="sm" onClick={() => setFailure(null)}>Dismiss</Button>
            )}
          </div>
        </div>
      )}

      {edits.pending && (
        <div className={styles.savingStrip} role="status">
          Saving…
        </div>
      )}

      {path !== null && (
        <header className={styles.readerHeader}>
          <div className={styles.readerHeaderLead}>
            {onToggleSidebar && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon={<FiSidebar aria-hidden="true" />}
                aria-label={sidebarCollapsed ? "Show vault explorer" : "Hide vault explorer"}
                aria-pressed={sidebarCollapsed}
                title={sidebarCollapsed ? "Show vault explorer" : "Hide vault explorer"}
                onClick={onToggleSidebar}
              />
            )}
            <div className={styles.documentName}>
              {breadcrumbs.length > 0 && (
                <div className={styles.breadcrumbs} aria-label="Note folder">
                  {breadcrumbs.map((segment, index) => (
                    <span key={`${segment}-${index}`} className={styles.breadcrumbSegment}>
                      {index > 0 && <FiChevronRight className={styles.breadcrumbSep} aria-hidden="true" />}
                      <span>{segment}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className={styles.titleRow}>
                <h2 tabIndex={-1} ref={titleRef}>{noteTitleOf(path)}</h2>
                {!currentEdit && noteMeta.actionCount > 0 && (
                  <Badge tone="accent" appearance="soft" className={styles.cueBadge}>
                    <FiZap aria-hidden="true" />
                    {noteMeta.actionCount} {noteMeta.actionCount === 1 ? "cue" : "cues"}
                  </Badge>
                )}
              </div>
            </div>
          </div>

          <div className={styles.readerHeaderActions}>
            {editable && !currentEdit && (
              <>
                <Button
                  size="sm"
                  icon={<FiPlus aria-hidden="true" />}
                  aria-label="Add action at the top of the note"
                  disabled={!note.data || note.isError || edits.pending}
                  onClick={() => note.data && open({ offset: getTopActionOffset(note.data.content) })}
                >
                  Add action
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<FiEdit3 aria-hidden="true" />}
                  disabled={!note.data || note.isError || edits.pending}
                  onClick={() => note.data && updateEdit(startNoteEdit(note.data))}
                >
                  Edit
                </Button>
              </>
            )}
            {editable && (showColumnsToggle || showOutlineToggle) && (
              <span className={styles.headerDivider} aria-hidden="true" />
            )}
            {showColumnsToggle && (
              <button
                type="button"
                className={styles.readerToggle}
                data-active={twoColumns}
                aria-label="Toggle two-column reading"
                aria-pressed={twoColumns}
                onClick={toggleColumns}
              >
                <FiColumns aria-hidden="true" />
                <span>Columns</span>
              </button>
            )}
            {showOutlineToggle && (
              <button
                type="button"
                className={`${styles.readerToggle} ${styles.outlineToggle}`}
                data-active={outlineOpen}
                aria-label={outlineOpen ? "Hide note outline" : "Show note outline"}
                aria-pressed={outlineOpen}
                title={outlineOpen ? "Hide outline panel" : "Show outline panel"}
                onClick={toggleOutline}
              >
                <FiList aria-hidden="true" />
                <span>Outline</span>
              </button>
            )}
          </div>
        </header>
      )}

      {path === null && onToggleSidebar && sidebarCollapsed && (
        <header className={styles.readerHeader}>
          <div className={styles.readerHeaderLead}>
            <Button
              variant="ghost"
              size="sm"
              icon={<FiSidebar aria-hidden="true" />}
              onClick={onToggleSidebar}
            >
              Show vault
            </Button>
          </div>
        </header>
      )}

      <div className={styles.readerStage}>
        <div
          ref={observeBody}
          className={styles.documentBody}
          key={path}
          data-editing={Boolean(currentEdit)}
          onScroll={event => {
            if (isActive && path !== null && !currentEdit) readerPosition?.remember(event.currentTarget);
          }}
        >
          {currentEdit ? (
            <>
              {note.isError && <p className={styles.error} role="alert">{note.error.message}</p>}
              <NoteEditor
                key={currentEdit.path}
                note={note.data}
                session={currentEdit}
                updateSession={updateCurrentEdit}
                isVisible={isVisible}
                onClose={closeEditor}
              />
            </>
          ) : path === null ? (
            <div className={styles.emptyWelcome}>
              <div className={styles.welcomeHero}>
                <div className={styles.welcomeEmblem} aria-hidden="true">
                  <FiBookOpen />
                </div>
                <h2 className={styles.welcomeTitle}>Select a note</h2>
                <p className={styles.welcomeSubtitle}>
                  Browse your Obsidian vault on the left, or press <kbd>/</kbd> to jump straight to a note during the session.
                </p>
              </div>

              {onSelectNote && recentPaths.length > 0 && (
                <div className={styles.quickSection}>
                  <h3 className={styles.quickHeading}>
                    <FiClock aria-hidden="true" />
                    Recently opened
                  </h3>
                  <div className={styles.quickGrid}>
                    {recentPaths.map(notePath => {
                      const folder = noteFolderOf(notePath);
                      return (
                        <button
                          key={notePath}
                          type="button"
                          className={styles.quickCard}
                          onClick={() => onSelectNote(notePath)}
                        >
                          <FiFileText className={styles.quickCardIcon} aria-hidden="true" />
                          <span className={styles.quickCardText}>
                            <span className={styles.quickCardTitle}>{noteTitleOf(notePath)}</span>
                            {folder && <span className={styles.quickCardFolder}>{folder}</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onSelectNote && rootNotes.length > 0 && (
                <div className={styles.quickSection}>
                  <h3 className={styles.quickHeading}>
                    <FiCompass aria-hidden="true" />
                    Quick access
                  </h3>
                  <div className={styles.quickGrid}>
                    {rootNotes.map(notePath => (
                      <button
                        key={notePath}
                        type="button"
                        className={styles.quickCard}
                        onClick={() => onSelectNote(notePath)}
                      >
                        <FiFileText className={styles.quickCardIcon} aria-hidden="true" />
                        <span className={styles.quickCardText}>
                          <span className={styles.quickCardTitle}>{noteTitleOf(notePath)}</span>
                          <span className={styles.quickCardFolder}>Vault root</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : note.isPending ? (
            <div className={styles.noteSkeleton} role="status" aria-label="Loading note…">
              <span className="visually-hidden">Loading note…</span>
              <div className={`skeleton ${styles.skeletonTitle}`} />
              <div className={`skeleton ${styles.skeletonLine}`} />
              <div className={`skeleton ${styles.skeletonLineShort}`} />
              <div className={`skeleton ${styles.skeletonBlock}`} />
              <div className={`skeleton ${styles.skeletonLine}`} />
            </div>
          ) : note.isError ? (
            <div className={styles.errorState}>
              <FiAlertTriangle className={styles.errorStateIcon} aria-hidden="true" />
              <p className={styles.error} role="alert">{note.error.message}</p>
            </div>
          ) : (
            <div className={styles.documentSheet} data-columns={twoColumns ? "2" : "1"}>
              <NoteMarkdown
                path={note.data.path}
                content={note.data.content}
                notePaths={notePaths}
                assetPaths={assetPaths}
                hideTopAdd
                editable={editable}
                editsDisabled={edits.pending}
                onAddAction={offset => open({ offset })}
                onEditAction={target => open({ target })}
                onDeleteAction={target => void remove(target)}
              />
            </div>
          )}
        </div>

        {showOutline && (
          <nav className={styles.outlineRail} aria-label="On this page">
            <p className={styles.outlineTitle}>On this page</p>
            <ul className={styles.outlineList}>
              {noteMeta.headings.map(heading => {
                const depth = Math.min(heading.level - noteMeta.minLevel, 3);
                return (
                  <li key={heading.line} data-depth={depth}>
                    <button
                      type="button"
                      className={styles.outlineItem}
                      onClick={() => scrollToHeading(heading.line)}
                    >
                      {heading.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
      </div>

      <ActionDialog
        isOpen={dialog !== null}
        // An invalid marker has nothing to start from, but is still being edited.
        initial={dialog && "target" in dialog ? editing?.initial ?? { label: "", effects: [] } : undefined}
        labelOptional={editing?.labelOptional}
        onSave={action => void save(action)}
        onClose={() => setDialog(null)}
      />
    </section>
  );
}
