import { useEffect, useRef, useState } from "react";
import { LuChevronRight, LuFileDiff, LuLoaderCircle } from "react-icons/lu";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import type { AiNoteChange } from "shared/domain/ai/chat.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { CompareView } from "src/pages/Notes/components/NoteHistory/CompareView.js";
import type { AiChatArea } from "./area.js";
import { DiffView } from "./DiffView.js";
import { noteName } from "./noteLinks.js";
import { canUndo, isLeft, useChangeTexts, type ChatChanges } from "./useChanges.js";
import styles from "./ChangedNotes.module.css";

const CHANGE_WORDS: Record<AiNoteChange["kind"], string> = { changed: "", new: "New", deleted: "Deleted" };
/** The review shows this many diffs from the start; each one is a request. */
const OPEN_IN_REVIEW = 20;

/** Notes, not changes: an answer and the GM can take turns at one note. */
export const countNotes = (changes: readonly AiNoteChange[]) => {
  const { size } = new Set(changes.map(({ path }) => path));
  return `${size} ${size === 1 ? "note" : "notes"}`;
};

const ChangeDetail = ({ note, changes, isReview }: { note: AiNoteChange; changes: ChatChanges; isReview: boolean }) => {
  const { data, error, refetch } = useChangeTexts(changes, note.id);
  if (error) {
    return (
      <p className={styles.problem} role="alert">
        {error.message}. <Button size="sm" onClick={() => void refetch()}>Try again</Button>
      </p>
    );
  }
  if (!data) return <p className={styles.path}>Reading the change…</p>;
  if (note.added + note.removed === 0) {
    return <p className={styles.path}>{note.kind === "changed" ? "Only the line endings differ." : "The note is empty."}</p>;
  }
  return <DiffView before={data.before} after={data.after} foldAfter={isReview ? 30 : 12} />;
};

interface ChangedNoteRowProps {
  note: AiNoteChange;
  area: AiChatArea;
  changes: ChatChanges;
  isReview?: boolean;
  startsOpen?: boolean;
}

const ChangedNoteRow = ({ note, area, changes, isReview = false, startsOpen = false }: ChangedNoteRowProps) => {
  const { id, path, kind, state, added, removed } = note;
  const [isOpen, setIsOpen] = useState(startsOpen);
  const isBusy = changes.busy.has(id);
  const problem = changes.problems.get(id);
  const name = noteName(path);
  return (
    <li className={styles.note} data-state={state}>
      <div className={styles.row}>
        <button type="button" className={styles.toggle} aria-expanded={isOpen} title={path} onClick={() => setIsOpen(!isOpen)}>
          <LuChevronRight aria-hidden="true" />
          <span className={styles.name}>{name}</span>
          {kind !== "changed" && <span className={styles.change} data-change={kind}>{CHANGE_WORDS[kind]}</span>}
          <span className={styles.count}>
            {added > 0 && <span data-type="added"><span aria-hidden="true">+{added}</span><span className="visually-hidden">{added} added</span></span>}
            {removed > 0 && <span data-type="removed"><span aria-hidden="true">−{removed}</span><span className="visually-hidden">{removed} removed</span></span>}
          </span>
        </button>
        {/* The list of notes learns of a new or restored one a few seconds later. */}
        {(area.notePaths.includes(path) || (kind === "deleted") === (state === "undone")) && (
          <Button size="sm" variant="ghost" aria-label={`Open ${name}`} onClick={() => area.openNote(path)}>Open</Button>
        )}
        {isReview && isLeft(note) && (
          <Button size="sm" variant="ghost" title="Leave it as it is and take it off this list" aria-label={`Keep ${name}`} disabled={isBusy} onClick={() => changes.keep(note)}>Keep</Button>
        )}
        {canUndo(note) && (
          <Button size="sm" variant="ghost" aria-label={`Undo ${name}`} loading={isBusy} onClick={() => changes.undo(note)}>Undo</Button>
        )}
        {state === "edited" && (
          <Button size="sm" variant="ghost" aria-haspopup="dialog" aria-label={`Compare ${name}`} disabled={isBusy} onClick={() => changes.compare(note)}>Compare</Button>
        )}
        {!isLeft(note) && <span className={styles.settled}>{state === "undone" ? "Undone" : "Kept"}</span>}
      </div>
      {state === "edited" && <p className={styles.warning}>Not undone: this note is not as the answer left it. Nothing was written.</p>}
      {state === "lost" && <p className={styles.warning}>This note is too large or not plain text, so its text was not kept and this cannot be undone here.</p>}
      {problem && <p className={styles.problem} role="alert">{problem}</p>}
      {isOpen && (
        <div className={styles.detail}>
          <p className={styles.path}>{path}</p>
          {state !== "lost" && <ChangeDetail note={note} changes={changes} isReview={isReview} />}
        </div>
      )}
    </li>
  );
};

/** The line under an answer: which notes it changed. Closed it is as high as the dots it replaces. */
export const AnswerChanges = ({ notes, area, changes }: { notes: AiNoteChange[]; area: AiChatArea; changes: ChatChanges }) => {
  const [isOpen, setIsOpen] = useState(false);
  const box = useRef<HTMLElement>(null);
  // It opens downwards, at the end of the list mostly out of sight.
  useEffect(() => { if (isOpen) box.current?.scrollIntoView({ block: "nearest" }); }, [isOpen]);
  const isBusy = notes.some(({ id }) => changes.busy.has(id));
  // What could not be undone says why in its row.
  const refused = notes.filter(({ id, state }) => state === "edited" || changes.problems.has(id)).length;
  const [knownRefused, setKnownRefused] = useState(refused);
  if (refused !== knownRefused) {
    setKnownRefused(refused);
    if (refused > knownRefused) setIsOpen(true);
  }
  const names = [...new Set(notes.map(({ path }) => noteName(path)))].join(", ");
  return (
    <section ref={box} className={styles.changes} aria-label="Notes changed by this answer">
      <div className={styles.summary}>
        <button type="button" className={styles.toggle} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          <LuFileDiff aria-hidden="true" />
          <span className={styles.summaryText}>
            <strong>{countNotes(notes)} changed</strong>
            <span className={styles.names}>{names}</span>
          </span>
          <LuChevronRight aria-hidden="true" />
        </button>
        {(isBusy || notes.some(canUndo)) && (
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => changes.undoAll(notes)}>
            {isBusy && <LuLoaderCircle className={styles.spin} aria-hidden="true" />}
            {notes.length > 1 ? "Undo all" : "Undo"}
          </Button>
        )}
      </div>
      {isOpen && (
        <ul className={styles.list}>
          {notes.map(note => <ChangedNoteRow key={note.id} note={note} area={area} changes={changes} />)}
        </ul>
      )}
    </section>
  );
};

/** Everything one chat changed, with every diff. What is decided here stays in it until it closes. */
export const ReviewDialog = ({ area, changes, onClose }: { area: AiChatArea; changes: ChatChanges; onClose: () => void }) => {
  const [settled] = useState(() => new Set(changes.all.filter(note => !isLeft(note)).map(({ id }) => id)));
  const notes = changes.all.filter(({ id }) => !settled.has(id));
  const skipped = notes.filter(({ state }) => state === "edited" || state === "lost");
  const isBusy = notes.some(({ id }) => changes.busy.has(id));
  const leaving: AiChatArea = { ...area, openNote: path => { onClose(); area.openNote(path); } };
  return (
    <Dialog isOpen onClose={onClose} title="Notes changed in this chat" className={styles.reviewDialog}>
      <div className={styles.reviewBar}>
        <span>{countNotes(notes)}{skipped.length > 0 && ` · “Undo all” leaves out ${countNotes(skipped)}, marked below`}</span>
        <Button size="sm" disabled={isBusy || !notes.some(canUndo)} onClick={() => changes.undoAll(notes)}>Undo all</Button>
      </div>
      <ul className={styles.list}>
        {notes.map((note, index) => <ChangedNoteRow key={note.id} note={note} area={leaving} changes={changes} isReview startsOpen={index < OPEN_IN_REVIEW} />)}
      </ul>
    </Dialog>
  );
};

const HINTS: Record<AiNoteChange["kind"], string> = {
  changed: "This note is not as the answer left it, so nothing was undone. Take back what you want; the right side can be edited.",
  deleted: "There is a note at this path again, so nothing was undone. Take over what you want; the right side can be edited.",
  new: "The answer made this note and it was edited since, so it was not removed. If you do not want it, delete it in the list of notes.",
};
const GONE = "There is no note at this path any more, so nothing was undone. This is its text from before the answer, to copy what you need.";

/** The text from before the answer beside the note as it is now, to put back by hand what should go back. */
export const UndoCompare = ({ note, area, changes }: { note: AiNoteChange; area: AiChatArea; changes: ChatChanges }) => {
  const { path, kind } = note;
  const texts = useChangeTexts(changes, note.id);
  const { readNote } = area;
  const [now, setNow] = useState<NoteDTO | null | undefined>(undefined);
  const [text, setText] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let isOver = false;
    readNote(path).then(read => { if (!isOver) setNow(read); }, () => { if (!isOver) setProblem("The note could not be read. Close this and try again."); });
    return () => { isOver = true; };
  }, [path, readNote]);
  const close = () => changes.compare(null);

  const save = async () => {
    if (!now || text === null || !texts.data) return;
    setIsSaving(true);
    setProblem(null);
    try {
      if (await area.saveNote(path, text, now.hash)) {
        // The GM has settled it by hand. With the old text back, the server finds it undone.
        if (text === texts.data.before) changes.undo(note);
        else changes.keep(note);
        return close();
      }
      setProblem("The note changed again. Nothing was written. Close this and compare once more.");
    } catch (error) {
      setProblem(`Not saved: ${error instanceof Error ? error.message : "the server did not answer"}. Your text is still here.`);
    }
    setIsSaving(false);
  };

  const canEdit = kind !== "new" && Boolean(now);
  const before = texts.data?.before ?? "";
  return (
    <Dialog isOpen onClose={close} title={`Undo in ${noteName(path)}`} className={styles.compareDialog} keepScrollOnReturn>
      <div className={styles.compare}>
        <p className={styles.hint}>{now === null && kind === "changed" ? GONE : HINTS[kind]}</p>
        {texts.data && now !== undefined && (
          <CompareView
            left={kind === "new" ? texts.data.after ?? "" : before}
            right={now?.content ?? ""}
            leftLabel={kind === "new" ? "What the answer wrote" : "Before the answer"}
            rightLabel={now ? "The note now" : "No note"}
            edit={canEdit ? { eol: (now?.content || before).includes("\r\n") ? "\r\n" : "\n", takeLabel: "Take the text from before", onEdit: setText } : undefined}
          />
        )}
        {(problem ?? texts.error) && <p className={styles.problem} role="alert">{problem ?? texts.error?.message}</p>}
        <div className="dialog-buttons">
          <Button onClick={close}>{canEdit ? "Cancel" : "Close"}</Button>
          {canEdit && <Button variant="primary" loading={isSaving} disabled={text === null || text === now?.content} onClick={() => void save()}>Save the note</Button>}
        </div>
      </div>
    </Dialog>
  );
};
