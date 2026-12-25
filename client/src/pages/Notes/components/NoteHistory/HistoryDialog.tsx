import { useMemo, useRef, useState, type RefObject } from "react";
import { FiClock } from "react-icons/fi";
import type { NoteVersionDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { isNoteChangedError, isUnanswered, useNoteVersion, useNoteVersions, useReloadNote, useSaveNote } from "../../api/query/useNoteQueries.js";
import { formatSize } from "../../services/vaultText.js";
import { CompareView } from "./CompareView.js";
import styles from "./NoteHistory.module.css";

/** The note as its view shows it. */
export interface ShownText {
  content: string;
  /** The hash of the file the text was read from. */
  hash: string;
  isDirty: boolean;
}

interface HistoryDialogProps {
  path: string;
  shown: ShownText;
  /** The same, asked when it matters: a picture can be put into the draft meanwhile. */
  getShown: () => ShownText | null;
  /** Why nothing can be restored now, such as a draft of another vault. */
  blocked: string | null;
  /** Puts a text into the draft as one undo step; false when that cannot be done now. */
  onUseInDraft: (content: string) => boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

const REASONS: Record<NoteVersionDTO["reason"], string> = {
  save: "Saved",
  autosave: "Saved automatically",
  cue: "Cue changed",
  restore: "Restored",
  "before-change": "Vault reorganised",
  agent: "Changed by an AI agent",
};

const KEPT_FOR = "Versions are kept for 30 days.";

const day = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** The texts a note had, each beside the one it has now, and the way back to one of them. */
export function HistoryDialog({ path, shown, getShown, blocked, onUseInDraft, returnFocusRef, onClose }: HistoryDialogProps) {
  const history = useNoteVersions(path);
  const saveNote = useSaveNote();
  const reloadNote = useReloadNote();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The version the GM is asked about, because the draft has changes. */
  const [asking, setAsking] = useState<string | null>(null);
  const isRestoring = useRef(false);
  const [busy, setBusy] = useState(false);

  const versions = useMemo(() => history.data?.versions ?? [], [history.data]);
  const chosen = versions.find(({ id }) => id === chosenId) ?? versions[0] ?? null;
  const text = useNoteVersion(path, chosen?.id ?? null);
  const days = useMemo(() => [...Map.groupBy(versions, ({ at }) => day.format(new Date(at)))], [versions]);
  const isSame = text.data?.content === shown.content;

  const restore = async (content: string) => {
    if (isRestoring.current || blocked) return;
    setProblem(null);
    if (getShown()?.isDirty) {
      setAsking(content);
      return;
    }
    isRestoring.current = true;
    setBusy(true);
    try {
      await saveNote.mutateAsync({ path, content, baseHash: shown.hash, reason: "restore" });
      onClose();
    } catch (failure) {
      const isRead = isNoteChangedError(failure) || isUnanswered(failure)
        ? await reloadNote(path).then(() => true, () => false)
        : false;
      const unread = "The note could not be read again either, so the comparison may show an older text. Close this and look again later.";
      if (isNoteChangedError(failure)) {
        setProblem(`The note changed on disk, so nothing was restored. ${isRead ? "Look at the comparison with its new text and try again." : unread}`);
      } else if (isUnanswered(failure)) {
        // The save may have worked all the same, which the file tells.
        setProblem(`No answer came from the server, so it is not known whether the text was restored. ${isRead ? "Look at the comparison before you try again." : unread}`);
      } else {
        setProblem(`Nothing was restored: ${messageOf(failure, "Failed to save the note")}`);
      }
    } finally {
      isRestoring.current = false;
      setBusy(false);
    }
  };

  const putInDraft = (content: string) => {
    setAsking(null);
    if (onUseInDraft(content)) onClose();
    else setProblem("The editor is not ready to take this text. Nothing was changed. Try again in a moment.");
  };

  return (
    <Dialog isOpen onClose={onClose} title="History" className={styles.dialog} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      <div className={styles.body}>
        {history.isPending ? (
          <p role="status">Loading the history…</p>
        ) : history.isError ? (
          <p role="alert" className={styles.problem}>
            {history.error.message}. <Button size="sm" onClick={() => void history.refetch()}>Try again</Button>
          </p>
        ) : history.data.problem !== null && versions.length === 0 ? (
          <EmptyState compact icon={<FiClock />} title="No history is kept" headingLevel={3}>
            {history.data.problem}. Earlier texts of a note are kept in the backup folder, for 30 days.
          </EmptyState>
        ) : versions.length === 0 ? (
          <EmptyState compact icon={<FiClock />} title="No earlier versions" headingLevel={3}>
            From now on the text that a save replaces is kept here. {KEPT_FOR}
          </EmptyState>
        ) : (
          <div className={styles.columns}>
            <nav className={styles.list} aria-label="Versions">
              {days.map(([name, inDay]) => (
                <section key={name}>
                  <h3 className={styles.day}>{name}</h3>
                  <ul>
                    {inDay.map(({ id, at, reason, size, outside }) => (
                      <li key={id}>
                        <button
                          type="button"
                          className={styles.version}
                          aria-current={id === chosen?.id ? "true" : undefined}
                          onClick={() => {
                            setChosenId(id);
                            setProblem(null);
                          }}
                        >
                          <span className={styles.time}>{time.format(new Date(at))}</span>
                          <span className={styles.size}>{formatSize(size)}</span>
                          <span className={styles.reason}>{REASONS[reason]}</span>
                          {outside && <span className={styles.reason}>Changed outside the app before this</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <p className={styles.hint}>Each is the text as it was until then. {KEPT_FOR}</p>
            </nav>
            <div className={styles.detail}>
              {text.isError ? (
                <p role="alert" className={styles.problem}>{text.error.message}</p>
              ) : !text.data || !chosen ? (
                <p role="status">Loading this version…</p>
              ) : (
                <CompareView
                  key={chosen.id}
                  left={text.data.content}
                  right={shown.content}
                  leftLabel={`Until ${time.format(new Date(chosen.at))}`}
                  rightLabel={shown.isDirty ? "Your unsaved text" : "The note now"}
                />
              )}
              {(problem ?? blocked) && <p role="alert" className={styles.problem}>{problem ?? blocked}</p>}
              <div className={styles.footer}>
                <Button onClick={onClose}>Close</Button>
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!text.data || isSame || blocked !== null}
                  title={isSame ? "The note has this text already" : undefined}
                  onClick={() => { if (text.data) void restore(text.data.content); }}
                >
                  Restore this version
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      <ConfirmDialog
        isOpen={asking !== null}
        title="Replace your unsaved text?"
        message="This note has unsaved changes. The old text takes their place in the editor. Undo brings your text back."
        confirmLabel="Replace"
        onCancel={() => setAsking(null)}
        onConfirm={() => { if (asking !== null) putInDraft(asking); }}
      />
    </Dialog>
  );
}
