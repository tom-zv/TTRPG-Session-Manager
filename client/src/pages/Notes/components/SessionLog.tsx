import { useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { FiFileText } from "react-icons/fi";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { folderLabelOf } from "shared/domain/notes/linkText.js";
import { noteTitleFromPath } from "shared/domain/notes/noteTemplate.js";
import { logLine } from "shared/domain/notes/sessionLog.js";
import { useCampaignLoadFailure, useCampaignScope, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { emptyView, PickerBrowser, type PickerView } from "src/components/Picker/PickerBrowser.js";
import { highlightMatch, PickerRowContent } from "src/components/Picker/pickerParts.js";
import { matchScore } from "src/components/Picker/soundTree.js";
import { NotesApi } from "../api/notesApi.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { useNoteTree } from "../api/query/useNoteQueries.js";
import type { Autosave } from "../services/autosave.js";
import { useAutosaveMode } from "../services/autosaveMode.js";
import { currentPathOf } from "../services/movedPaths.js";
import type { NoteTabSession } from "../services/noteTabSession.js";
import { addToEdit, addToFile, findOpenEdit } from "../services/sessionCapture.js";
import { renameSessionNotes, sessionNoteOf, setSessionNote, useSessionNote } from "../services/sessionNote.js";
import styles from "./SessionLog.module.css";

const HINTS = [
  { keys: ["↑", "↓"], label: "Move" },
  { keys: ["Enter"], label: "Choose" },
  { keys: ["Esc"], label: "Close" },
];

interface Target { path: string; vaultId: string }

/** What the GM is writing. It outlives the field, which can close over a line that is not saved. */
interface Entry {
  text: string;
  /** When the field was opened for it. */
  at: Date;
  /** A save of it failed: it keeps its time. */
  hasFailed: boolean;
  /** The note it was sent to by a save without an answer. Until that is settled it changes neither text nor note. */
  sentTo: Target | null;
  sentOver: readonly string[];
}
const newEntry = (): Entry => ({ text: "", at: new Date(), hasFailed: false, sentTo: null, sentOver: [] });

interface Vault extends NoteTreeDTO { vaultId: string }

interface SessionLogProps {
  accountId: string;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
  autosave: Autosave;
}

/** The GM's shortcut and field that add one line with its time to this session's note, over any page. */
export function SessionLog({ accountId, tabSessions, autosave }: SessionLogProps) {
  const id = useId();
  const queryClient = useQueryClient();
  const { ready, campaignId } = useCampaignScope();
  const campaignFailure = useCampaignLoadFailure();
  const campaign = useSelectedCampaign();
  const [isAutosaveOn] = useAutosaveMode();
  const tree = useNoteTree({ enabled: false }).data;
  const vaultId = tree?.vaultId ?? null;
  const note = useSessionNote(vaultId === null ? null : { accountId, vaultId }, campaignId);

  const [isOpen, setIsOpen] = useState(false);
  const [entry, setEntry] = useState(newEntry);
  const [isSending, setIsSending] = useState(false);
  // State lags behind a second Enter pressed before the next render.
  const sending = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The line went into a text that nothing saves by itself. */
  const [inDraft, setInDraft] = useState<string | null>(null);
  const [done, setDone] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  // The field had the focus until now.
  useLayoutEffect(() => { if (inDraft) closeRef.current?.focus(); }, [inDraft]);
  const [look, setLook] = useState<{ isLooking: boolean; failure: string | null }>({ isLooking: false, failure: null });
  const [isChoosing, setIsChoosing] = useState(false);
  const [view, setView] = useState<PickerView>(emptyView);
  const lineRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const renamed = useRef<((path: string) => string) | null>(null);

  /** Reads which vault is connected and what is in it. The kept notes follow what was moved. */
  const readVault = async (): Promise<Vault> => {
    const found = await NotesApi.getTree();
    if (!found.configured || !found.vaultId) throw new Error("No notes vault is connected");
    const scope = { accountId, vaultId: found.vaultId };
    const paths = new Set(found.notes.map(({ path }) => path));
    const kept = sessionNoteOf(scope, campaignId).path;
    const edited = [...tabSessions.values()].flatMap(session => session.getSnapshot().edit?.path ?? []);
    renamed.current = null;
    if (!found.truncated && [kept, entry.sentTo?.path, ...edited].some(path => path && !paths.has(path))) {
      const { operation, vaultId: of } = await NotesApi.getOperations();
      renamed.current = operation?.kind === "move" && of === found.vaultId ? currentPathOf(operation, paths) : null;
      if (renamed.current) renameSessionNotes(scope, renamed.current);
    }
    await queryClient.cancelQueries({ queryKey: NOTE_KEYS.tree(), exact: true });
    queryClient.setQueryData<NoteTreeDTO>(NOTE_KEYS.tree(), found);
    return { ...found, vaultId: found.vaultId };
  };

  const lookAgain = async () => {
    setLook({ isLooking: true, failure: null });
    try {
      await readVault();
      setLook({ isLooking: false, failure: null });
    } catch (error) {
      setLook({ isLooking: false, failure: error instanceof Error ? error.message : "Failed to load the notes" });
    }
  };

  const open = () => {
    setEntry(current => (current.hasFailed ? current : { ...current, at: new Date() }));
    if (!entry.hasFailed) setProblem(null);
    setInDraft(null);
    setDone("");
    setIsChoosing(false);
    setView(emptyView);
    setIsOpen(true);
    void lookAgain();
  };

  useKeyboardShortcuts({
    id: "session-log",
    title: "Session log",
    priority: 20,
    enabled: true,
    shortcuts: [{
      id: "session-log",
      bindings: [{ code: "KeyJ", alt: true }],
      label: "Add a line to this session's note",
      section: "global",
      allowInInput: true,
      action: open,
    }],
  });

  const isMissing = (path: string) => tree !== undefined && !tree.truncated && !tree.notes.some(found => found.path === path);
  const hasCampaign = ready && !campaignFailure;
  const target: Target | null = entry.sentTo
    ?? (hasCampaign && vaultId !== null && note.path !== null && !isMissing(note.path) ? { path: note.path, vaultId } : null);
  /** Nothing is asked before it is known that there is no note. */
  const needsNote = hasCampaign && target === null && vaultId !== null && !look.isLooking && look.failure === null;
  const isPicking = !entry.sentTo && !inDraft && hasCampaign && tree !== undefined && (needsNote || isChoosing);
  const reason = note.path !== null && needsNote
    ? `${note.path} is no longer in the vault. Choose the note for this session.`
    : needsNote && note.isElsewhere
      ? "The note chosen for this session is in another vault. Choose one here."
      : needsNote ? "Choose the note for this session." : null;

  const rows = useMemo(() => {
    if (!isPicking) return [];
    const term = view.query.trim().toLowerCase();
    const tokens = term.split(/\s+/);
    return (tree?.notes ?? [])
      .flatMap(({ path }) => {
        const score = term ? matchScore({ id: 0, name: noteTitleFromPath(path), folderPath: path }, term, tokens) : 0;
        return score === null ? [] : [{ path, score }];
      })
      .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
  }, [isPicking, tree, view.query]);

  const close = () => {
    if (!sending.current) setIsOpen(false);
  };
  const fail = (message: string | null) => {
    setProblem(message);
    setEntry(current => ({ ...current, hasFailed: true }));
  };
  const finish = (path: string) => {
    setEntry(newEntry());
    setProblem(null);
    setDone(`Added to ${noteTitleFromPath(path)}`);
    setIsOpen(false);
  };

  /** False when no tab edits the note and the line belongs in the file. */
  const sendToEdit = async (to: Target, line: string): Promise<boolean> => {
    const found = findOpenEdit(tabSessions.values(), to, renamed.current);
    if (found.kind === "none") return false;
    if (found.kind === "refused") {
      fail(found.reason);
      return true;
    }
    const added = await addToEdit(queryClient, found.session, line);
    if (!added.ok) {
      fail(added.error);
      return true;
    }
    // Saved now where autosave may, so that the field can tell what came of it.
    const isSaved = isAutosaveOn && await autosave.flushEdit(added.value.id) === true;
    if (isSaved) finish(to.path);
    else {
      setEntry(newEntry());
      setProblem(null);
      setInDraft(to.path);
    }
    return true;
  };

  const send = async () => {
    const line = logLine(entry.text, entry.at);
    if (!line.ok) return setProblem(line.error);
    const { sentTo, sentOver } = entry;
    if (target && !sentTo && await sendToEdit(target, line.value)) return;

    let vault: Vault;
    try {
      vault = await readVault();
      setLook({ isLooking: false, failure: null });
    } catch (error) {
      return fail(`The notes could not be read: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    if (sentTo && sentTo.vaultId !== vault.vaultId) {
      return fail("Another vault is connected now, so it cannot be looked up whether the line was saved");
    }
    const path = sentTo ? renamed.current?.(sentTo.path) ?? sentTo.path : sessionNoteOf({ accountId, vaultId: vault.vaultId }, campaignId).path;
    // The field asks for a note, and why.
    if (path === null || (!sentTo && !vault.truncated && !vault.notes.some(found => found.path === path))) return fail(null);
    if (target && !sentTo && target.vaultId !== vault.vaultId) {
      return fail("Another vault is connected now. Look at the note below before you add the line");
    }
    const to = { path, vaultId: vault.vaultId };
    if (!sentTo && await sendToEdit(to, line.value)) return;

    const outcome = await addToFile(queryClient, {
      path, line: line.value, sentOver, isEdited: () => findOpenEdit(tabSessions.values(), to, renamed.current).kind !== "none",
    });
    switch (outcome.kind) {
      case "saved": return finish(path);
      case "edited":
        // What was sent without an answer is not in the file, so nothing holds the line yet.
        if (!await sendToEdit(to, line.value)) fail("A tab just closed this note. Try again");
        return;
      case "missing": return fail(`${path} is no longer in the vault, or cannot be read`);
      case "refused": return fail(outcome.reason);
      case "unknown":
        setEntry(current => ({ ...current, hasFailed: true, sentTo: to, sentOver: outcome.sentOver }));
        setProblem(`No answer came (${outcome.reason}), so it is not known whether the line was saved. Trying again looks into the note first`);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (sending.current) return;
    if (inDraft) return close();
    if (isPicking) return searchRef.current?.focus();
    if (campaignFailure || !ready) return;
    sending.current = true;
    setIsSending(true);
    setProblem(null);
    void send().catch((error: unknown) => fail(error instanceof Error ? error.message : "The line could not be saved")).finally(() => {
      sending.current = false;
      setIsSending(false);
    });
  };

  const time = entry.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const shown = inDraft ?? target?.path;

  return (
    <>
      {/* On the body, because the Notes page is hidden while another section is open. */}
      {createPortal(<span className="visually-hidden" role="status">{done}</span>, document.body)}
      <Dialog
        isOpen={isOpen}
        onClose={close}
        title="Add to the session log"
        className={styles.dialog}
        initialFocusRef={lineRef}
        keepScrollOnReturn
        keepOpenOnHistoryButtons
      >
        <form className={styles.form} onSubmit={submit}>
          {inDraft ? (
            <p className={styles.draft} role="status">In your draft, not saved yet.</p>
          ) : (
            <div className={styles.line}>
              <label htmlFor={`${id}-line`} className={styles.time}>{time}<span className="visually-hidden"> What happened</span></label>
              <input
                ref={lineRef}
                id={`${id}-line`}
                autoComplete="off"
                placeholder="What happened"
                value={entry.text}
                readOnly={isSending || entry.sentTo !== null}
                aria-describedby={`${id}-note`}
                onChange={event => {
                  const text = event.target.value;
                  setEntry(current => ({ ...current, text }));
                  setProblem(null);
                }}
              />
            </div>
          )}
          <div className={styles.note} id={`${id}-note`}>
            {campaignFailure ? (
              <>
                <span>Your campaigns could not be loaded, so this session&apos;s note is not known.</span>
                <Button size="sm" loading={campaignFailure.isRetrying} onClick={campaignFailure.retry}>Try again</Button>
              </>
            ) : shown ? (
              <>
                <FiFileText aria-hidden="true" />
                <span className={styles.path}>{noteTitleFromPath(shown)} <span className={styles.folder}>{folderLabelOf(shown)}</span></span>
                {!inDraft && !entry.sentTo && (
                  <Button size="sm" variant="ghost" disabled={isSending} aria-expanded={isPicking} onClick={() => {
                    setIsChoosing(!isChoosing);
                    if (!isChoosing) requestAnimationFrame(() => searchRef.current?.focus());
                  }}>
                    Change
                  </Button>
                )}
              </>
            ) : look.failure !== null ? (
              <>
                <span>The notes could not be read: {look.failure}</span>
                <Button size="sm" onClick={() => void lookAgain()}>Try again</Button>
              </>
            ) : reason ? <span role="status">{reason}</span> : <span role="status">Looking for this session&apos;s note…</span>}
          </div>
          {problem && <p className={styles.problem} role="alert">{problem}. Your line is kept here.</p>}
          <div className={styles.footer}>
            {entry.sentTo && (
              <Button size="sm" variant="ghost" disabled={isSending} onClick={() => {
                setEntry(newEntry());
                setProblem(null);
                lineRef.current?.focus();
              }}>
                Discard the line
              </Button>
            )}
            {inDraft ? (
              <Button key="close" ref={closeRef} type="submit" size="sm" variant="primary">Done</Button>
            ) : (
              <Button key="add" type="submit" size="sm" variant="primary" loading={isSending}>{entry.sentTo ? "Try again" : "Add"}</Button>
            )}
          </div>
        </form>
        {isPicking && (
          <PickerBrowser
            inputRef={searchRef}
            label="Find a note"
            placeholder="Find a note…"
            view={view}
            onViewChange={change => setView(current => ({ ...current, ...change }))}
            rows={rows.map(({ path }) => ({
              id: path,
              name: noteTitleFromPath(path),
              content: (
                <PickerRowContent
                  lead={<FiFileText aria-hidden="true" />}
                  title={highlightMatch(noteTitleFromPath(path), view.query)}
                  secondary={folderLabelOf(path)}
                />
              ),
              choose: () => {
                setSessionNote({ accountId, vaultId: vaultId! }, campaignId, path);
                setIsChoosing(false);
                setProblem(null);
                lineRef.current?.focus();
              },
            }))}
            listLabel="Notes"
            scopeLabel={campaign ? `Notes for ${campaign.name}` : "Notes"}
            notices={tree?.truncated ? ["The vault has more notes than are listed here."] : []}
            emptyText="No note matches."
            hints={HINTS}
          />
        )}
      </Dialog>
    </>
  );
}
