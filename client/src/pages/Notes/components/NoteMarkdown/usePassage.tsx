import { useMemo, type FC } from "react";
import { findPassageRange, type PassageRange } from "shared/domain/notes/linkTarget.js";
import { Button } from "src/components/Button/Button.js";
import { NotesApiError } from "../../api/notesApi.js";
import { useEmbeddedNote } from "../../api/query/useNoteQueries.js";
import styles from "./NoteMarkdown.module.css";

export type Passage =
  | { status: "loading" }
  /** `retry` is left out when trying again cannot help. */
  | { status: "failed"; message: string; retry?: () => void; retrying?: boolean }
  | { status: "ready"; content: string; range: PassageRange | null };

const REFUSALS: Record<number, string> = {
  401: "You are not allowed to read this note.",
  403: "You are not allowed to read this note.",
  404: "This note was deleted.",
  413: "This note is too large to show here.",
};

/** A passage of another note, as an embed or a preview shows it; `range` is null for the whole note. */
export function usePassage(path: string, fragment: string | undefined, { enabled }: { enabled: boolean }): Passage {
  const note = useEmbeddedNote(path, { enabled });
  const content = note.data?.content;
  const range = useMemo(
    () => (content === undefined || fragment === undefined ? undefined : findPassageRange(content, fragment)),
    [content, fragment],
  );
  const refusal = note.error instanceof NotesApiError ? REFUSALS[note.error.status] : undefined;
  if (refusal) return { status: "failed", message: refusal };
  // Another failure keeps what was read before.
  if (content === undefined) {
    return note.isError
      ? { status: "failed", message: "This note could not be loaded.", retry: () => void note.refetch(), retrying: note.isFetching }
      : { status: "loading" };
  }
  if (range === null) {
    const missing = fragment!.startsWith("^") ? "No block" : "No heading";
    return { status: "failed", message: `${missing} “${fragment}” in this note.` };
  }
  return { status: "ready", content, range: range ?? null };
}

/** Loading, or why there is nothing to show. */
export const PassageState: FC<{ passage: Exclude<Passage, { status: "ready" }> }> = ({ passage }) =>
  passage.status === "loading" ? (
    <p className={styles.passageLoading} role="status">Loading…</p>
  ) : (
    <div className={styles.embedNotice}>
      <span role="status">{passage.message}</span>
      {passage.retry && (
        <Button variant="ghost" size="sm" disabled={passage.retrying} onClick={passage.retry}>Try again</Button>
      )}
    </div>
  );
