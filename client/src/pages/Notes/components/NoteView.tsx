import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import {
  FiAlertTriangle,
  FiBookOpen,
  FiClock,
  FiCompass,
  FiEdit3,
  FiFileText,
  FiList,
  FiSidebar,
  FiZap,
} from "react-icons/fi";
import { LuNewspaper } from "react-icons/lu";
import { useLocation } from "react-router-dom";
import { formatActionMarker, formatLinkCloseMarker } from "shared/domain/notes/actionMarker.js";
import { scanActions, type FoundAction, type MarkerProblem } from "shared/domain/notes/actionScanner.js";
import type { NoteAction } from "shared/domain/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { NotesApiError } from "../api/notesApi.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { useNote, useReloadNote } from "../api/query/useNoteQueries.js";
import { useDraftRecoveryContext } from "../hooks/useDraftRecovery.js";
import { isNoteDraftDirty } from "../hooks/useNoteDraft.js";
import { useNoteEdits, type EditStatus } from "../hooks/useNoteEdits.js";
import type { DraftRecoveryRecord } from "../services/draftRecovery.js";
import {
  startNoteEdit,
  startRestoredNoteEdit,
  type ActionEditFailure,
  type NoteEditSession,
  type NoteTabSessionControl,
} from "../services/noteTabSession.js";
import { ActionDialog } from "./ActionDialog/ActionDialog.js";
import { NoteEditor } from "./NoteEditor/NoteEditor.js";
import { NoteReaderActions, type NoteReaderAction } from "./NoteReaderActions.js";
import styles from "./Notes.module.css";
import { NoteMarkdown } from "./NoteMarkdown/NoteMarkdown.js";

/**
 * A one-time request for the tab that shows `path`: reveal a source line in the rendered note,
 * start editing a note that was just created, or continue a recovered draft in the editor.
 * `token` tells repeated requests apart, so a second jump within the open note runs again while an
 * unrelated render never repeats one.
 */
export type NoteIntent = NoteIntentRequest & { token: number };
export type NoteIntentRequest = { path: string } & (
  | { kind: "reveal"; line: number }
  | { kind: "edit" }
  | { kind: "restore"; record: DraftRecoveryRecord }
);

/** How long a revealed passage stays marked. */
const REVEAL_MARK_MS = 1600;

/**
 * The rendered block that best shows source `line`: the innermost block covering it, otherwise
 * the next block after it (a hidden frontmatter or comment line), otherwise the last one before it.
 */
export function findSourceBlock(container: HTMLElement, line: number): HTMLElement | null {
  let covering: { element: HTMLElement; start: number; end: number } | null = null;
  let after: HTMLElement | null = null;
  let before: HTMLElement | null = null;
  for (const element of container.querySelectorAll<HTMLElement>("[data-source-line]")) {
    const start = Number(element.dataset.sourceLine);
    const end = Number(element.dataset.sourceEndLine ?? start);
    if (!Number.isFinite(start)) continue;
    if (start <= line && line <= end) {
      // Later starts and shorter spans are deeper; on a tie the later element is the nested one.
      if (!covering || start > covering.start || (start === covering.start && end <= covering.end)) {
        covering = { element, start, end };
      }
    } else if (start > line) {
      after ??= element;
    } else {
      before = element;
    }
  }
  return covering?.element ?? after ?? before;
}

interface NoteViewProps {
  path: string | null;
  notePaths: string[];
  assetPaths: string[];
  recentPaths?: string[];
  onSelectNote?: (path: string) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  twoColumns?: boolean;
  onToggleColumns?: () => void;
  /** Whether this tab is visible in its pane. */
  isVisible?: boolean;
  /** Told when the editor starts or stops holding changes that are not saved. */
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
  tabSession?: NoteTabSessionControl;
  /** A reveal or edit request for this tab's note; see `NoteIntent`. */
  intent?: NoteIntent | null;
  /** Told once a request was carried out or cannot be. */
  onIntentDone?: (token: number) => void;
}

type DialogTarget = { offset: number; headingLabel: string } | { target: FoundAction | MarkerProblem };

/** An open action dialog, with the note version its offset or target was read from. */
type DialogState = { path: string; hash: string } & DialogTarget;

interface OutlineHeading {
  line: string;
  label: string;
  level: number;
  children: OutlineHeading[];
}

/** A link's own label is optional: its phrase is the label when it has none. */
function dialogAction(target: FoundAction, content: string): { initial: NoteAction; labelOptional: boolean } {
  if (!target.wrapped) return { initial: target.action, labelOptional: false };
  const phrase = content.slice(target.wrapped.start, target.wrapped.end).trim();
  const label = target.action.label === phrase ? "" : target.action.label;
  return { initial: { ...target.action, label }, labelOptional: true };
}

function readOutline(container: HTMLElement) {
  const sections: OutlineHeading[] = [];
  const parents: OutlineHeading[] = [];
  const headings = container.querySelectorAll<HTMLHeadingElement>("[data-heading-label]");
  let count = 0;
  for (const target of headings) {
    const { headingLabel: label, headingLine: line } = target.dataset;
    if (!label || !line) continue;
    const level = Number(target.tagName.slice(1));
    const heading: OutlineHeading = { line, label, level, children: [] };
    while (parents.length && parents[parents.length - 1].level >= level) parents.pop();
    (parents.at(-1)?.children ?? sections).push(heading);
    parents.push(heading);
    count++;
  }
  return { sections, count };
}

function OutlineList({ headings, onSelect }: { headings: OutlineHeading[]; onSelect: (line: string) => void }) {
  return (
    <ul className={styles.outlineList}>
      {headings.map(({ line, label, children }) => (
        <li key={line}>
          <button
            type="button"
            className={styles.outlineItem}
            onClick={() => onSelect(line)}
          >
            {label}
          </button>
          {children.length > 0 && <OutlineList headings={children} onSelect={onSelect} />}
        </li>
      ))}
    </ul>
  );
}

const noteTitleOf = (notePath: string) => notePath.split("/").at(-1)?.replace(/\.md$/, "") ?? notePath;
const noteFolderOf = (notePath: string) => (notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "");

export function NoteView({
  path,
  notePaths,
  assetPaths,
  recentPaths = [],
  onSelectNote,
  sidebarCollapsed = false,
  onToggleSidebar,
  twoColumns = false,
  onToggleColumns,
  isVisible = true,
  onUnsavedChange,
  tabSession,
  intent,
  onIntentDone,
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
  const [outline, setOutline] = useState<{ sections: OutlineHeading[]; count: number }>({ sections: [], count: 0 });
  const outlineOpen = tabSession?.state.outlineOpen ?? localOutlineOpen;
  const toggleOutline = tabSession?.toggleOutline ?? (() => setLocalOutlineOpen(open => !open));
  // A draft with changes keeps its own text: activating the page or Refresh does not read the note.
  const note = useNote(path, { enabled: isActive && !unsaved });
  const isReading = !currentEdit && Boolean(note.data) && !note.isError;
  const queryClient = useQueryClient();
  const reloadNote = useReloadNote();
  // A new edit belongs to the vault the workspace shows now.
  const vaultId = useDraftRecoveryContext()?.currentVaultId ?? null;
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
  const openEditor = () => {
    if (!note.data) return;
    titleRef.current?.focus();
    updateEdit(startNoteEdit(note.data, vaultId));
  };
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

  // One request per token; see `NoteIntent`.
  const handledIntent = useRef<number | null>(null);
  const focusEditorFor = useRef<symbol | null>(null);
  const revealMark = useRef<{ element: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);
  const clearRevealMark = () => {
    if (!revealMark.current) return;
    clearTimeout(revealMark.current.timer);
    revealMark.current.element.removeAttribute("data-revealed");
    revealMark.current = null;
  };
  const pendingIntentFor = (kind: NoteIntent["kind"]) =>
    intent?.kind === kind && intent.path === path && isActive && handledIntent.current !== intent.token
      ? intent
      : null;
  const finishIntent = (token: number) => {
    handledIntent.current = token;
    onIntentDone?.(token);
  };

  // After the reader position is restored, so a reveal wins over the remembered scroll.
  useLayoutEffect(() => {
    const pendingIntent = pendingIntentFor("reveal");
    if (pendingIntent?.kind !== "reveal") return;
    // The source editor has no rendered blocks; the hit stays a search result.
    if (currentEdit || note.isError) return finishIntent(pendingIntent.token);
    // Wait for the current file, since the hit's line comes from the saved text.
    if (!note.data || note.isFetching || !bodyRef.current) return;
    const found = findSourceBlock(bodyRef.current, pendingIntent.line);
    // An empty anchor stands for its callout.
    const target = found?.hasAttribute("data-source-anchor") ? found.closest<HTMLElement>("aside") ?? found : found;
    if (target) {
      target.scrollIntoView({ block: "center" });
      clearRevealMark();
      target.setAttribute("data-revealed", "");
      revealMark.current = { element: target, timer: setTimeout(clearRevealMark, REVEAL_MARK_MS) };
    }
    finishIntent(pendingIntent.token);
  });

  // A passive effect: a new tab's session only accepts changes once the page has committed it.
  useEffect(() => {
    const pendingIntent = pendingIntentFor("edit");
    if (!pendingIntent || (!note.data && !note.isError)) return;
    if (note.data && !currentEdit) {
      const started = startNoteEdit(note.data, vaultId);
      focusEditorFor.current = started.id;
      updateEdit(started);
    }
    finishIntent(pendingIntent.token);
  });

  /**
   * Before any save, tells the GM whether the file moved on from the draft's base or is gone. The
   * editor refuses to save until this settles.
   */
  const checkRestoredDraft = async (restored: NoteEditSession) => {
    let found: Partial<Pick<NoteEditSession, "restoreWarning" | "error">>;
    try {
      const current = await reloadNote(restored.path);
      found = { restoreWarning: current.hash === restored.draft.baseHash ? null : "changed" };
    } catch (failure) {
      if (failure instanceof NotesApiError && failure.status === 404) {
        found = { restoreWarning: "missing" };
      } else {
        const reason = failure instanceof Error ? failure.message : "Failed to load the note";
        found = { error: "Could not check this note on disk: " + reason };
      }
    }
    // A warning only while the draft still starts from the same base: a reload in the meantime decides.
    updateEdit(current => {
      if (current?.id !== restored.id) return current;
      const sameBase = current.draft.baseHash === restored.draft.baseHash;
      return { ...current, ...(sameBase || found.error ? found : {}), restoreChecking: false };
    });
  };

  // A recovered draft replaces whatever this tab holds (Notes picks a tab without other changes or
  // asks first) and keeps its own text and base hash; nothing is written until the GM saves.
  useEffect(() => {
    const pendingIntent = pendingIntentFor("restore");
    if (pendingIntent?.kind !== "restore") return;
    const restored = startRestoredNoteEdit(pendingIntent.record);
    focusEditorFor.current = restored.id;
    updateEdit(restored);
    finishIntent(pendingIntent.token);
    void checkRestoredDraft(restored);
  });

  useLayoutEffect(() => {
    if (!editId || focusEditorFor.current !== editId) return;
    focusEditorFor.current = null;
    const field = bodyRef.current?.querySelector("textarea");
    field?.focus();
    field?.setSelectionRange(0, 0);
  }, [editId]);

  // Only the pending timer needs clearing when the view goes away.
  useEffect(() => clearRevealMark, []);

  const updateOutline = useCallback((sheet: HTMLDivElement) => setOutline(readOutline(sheet)), []);

  const scrollToHeading = (line: string) => {
    const target = bodyRef.current?.querySelector(`[data-heading-line="${line}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Leaving the note closes its dialog: it must not float over another note or page.
  if (dialog && (!isActive || dialog.path !== path)) setDialog(null);

  const open = (at: DialogTarget) => {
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

  const actionCount = useMemo(() => note.data ? scanActions(note.data.content).actions.length : 0, [note.data]);
  const dialogSubtitle = dialog && "offset" in dialog && dialog.headingLabel
    ? `Under ${dialog.headingLabel}`
    : undefined;
  const dialogLinkText = dialog && "target" in dialog && "form" in dialog.target && dialog.target.wrapped && note.data
    ? note.data.content.slice(dialog.target.wrapped.start, dialog.target.wrapped.end).trim()
    : undefined;

  const rootNotes = useMemo(
    () => notePaths.filter(notePath => !notePath.includes("/")).slice(0, 6),
    [notePaths],
  );

  const showEdit = editable && !currentEdit;
  const showColumnsToggle = isReading && onToggleColumns !== undefined;
  const showOutlineToggle = isReading && outline.count >= 2;
  const showOutline = showOutlineToggle && outlineOpen;
  const readerActions: NoteReaderAction[] = [
    ...(showEdit ? [{
      label: "Edit",
      icon: <FiEdit3 aria-hidden="true" />,
      disabled: !note.data || note.isError || edits.pending,
      onClick: openEditor,
    }] : []),
    ...(showColumnsToggle ? [{
      label: "Columns",
      ariaLabel: "Toggle two-column reading",
      icon: <LuNewspaper aria-hidden="true" />,
      title: "Use two columns when the pane is wide enough",
      pressed: twoColumns,
      onClick: onToggleColumns,
    }] : []),
    ...(showOutlineToggle ? [{
      label: "Outline",
      ariaLabel: outlineOpen ? "Hide note outline" : "Show note outline",
      icon: <FiList aria-hidden="true" />,
      title: outlineOpen ? "Hide outline panel" : "Show outline panel",
      pressed: outlineOpen,
      onClick: toggleOutline,
      className: styles.outlineToggle,
    }] : []),
  ];

  const documentFolder = path === null ? "" : noteFolderOf(path).replaceAll("/", " › ");
  const documentFilename = path === null ? "" : noteTitleOf(path);
  const documentName = documentFolder ? `${documentFolder} › ${documentFilename}` : documentFilename;

  return (
    <section className={styles.reader} aria-label="Selected note">
      <header className={styles.readerHeader} data-blank={(path === null && !sidebarCollapsed) || undefined}>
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
          {path !== null && (
            <h2 className={styles.documentName} tabIndex={-1} ref={titleRef} aria-label={documentName} title={documentName}>
              {documentFolder && <span className={styles.documentFolder}>{documentFolder} ›</span>}
              <span className={styles.documentFilename}>{documentFilename}</span>
            </h2>
          )}
          {!currentEdit && actionCount > 0 && (
            <Badge appearance="outline" className={styles.cueBadge}>
              <FiZap aria-hidden="true" />
              {actionCount} {actionCount === 1 ? "cue" : "cues"}
            </Badge>
          )}
        </div>
        {(showEdit || showColumnsToggle || showOutlineToggle) && path !== null && (
          <NoteReaderActions actions={readerActions} isActive={isActive} />
        )}
      </header>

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

      <div className={styles.readerStage}>
        <div
          ref={bodyRef}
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
                editable={editable}
                editsDisabled={edits.pending}
                onRendered={updateOutline}
                onAddAction={(offset, headingLabel) => open({ offset, headingLabel })}
                onEditAction={target => open({ target })}
                onDeleteAction={target => void remove(target)}
              />
            </div>
          )}
        </div>

        {showOutline && (
          <nav className={styles.outlineRail} aria-label="On this page">
            <p className={styles.outlineTitle}>On this page</p>
            <OutlineList headings={outline.sections} onSelect={scrollToHeading} />
          </nav>
        )}
      </div>

      <ActionDialog
        isOpen={dialog !== null}
        // An invalid marker has nothing to start from, but is still being edited.
        initial={dialog && "target" in dialog ? editing?.initial ?? { label: "", effects: [] } : undefined}
        mode={dialog && "target" in dialog ? "edit" : "add"}
        subtitle={dialogSubtitle}
        linkText={dialogLinkText}
        labelOptional={editing?.labelOptional}
        onSave={action => void save(action)}
        onClose={() => setDialog(null)}
      />
    </section>
  );
}
