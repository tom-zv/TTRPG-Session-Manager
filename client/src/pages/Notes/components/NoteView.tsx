import { useLocation } from "react-router-dom";
import { useNote } from "../api/query/useNoteQueries.js";
import styles from "./Notes.module.css";

export function NoteView({ path }: { path: string | null }) {
  const isActive = useLocation().pathname === "/notes";
  const note = useNote(path, { enabled: isActive });

  return (
    <section className={styles.reader} aria-label="Selected note">
      {path === null ? (
        <p className={styles.status}>Select a note</p>
      ) : note.isPending ? (
        <p className={styles.status} role="status">Loading note…</p>
      ) : note.isError ? (
        <p className={styles.error} role="alert">{note.error.message}</p>
      ) : (
        <pre className={styles.content}>{note.data.content}</pre>
      )}
    </section>
  );
}
