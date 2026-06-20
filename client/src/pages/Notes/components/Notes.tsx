import { useEffect, useMemo, useRef, type FC } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { PageHeader } from "src/components/PageHeader/PageHeader.js";
import { useNoteTree, useOpenNote, useRefreshNotes } from "../api/query/useNoteQueries.js";
import { useSelectedNote } from "../hooks/useSelectedNote.js";
import { NoteTree } from "./NoteTree.js";
import { NoteView } from "./NoteView.js";
import styles from "./Notes.module.css";

export const Notes: FC = () => {
  const { currentUser, isLoading } = useAuth();
  const isGm = currentUser?.isGm === true;
  const isActive = useLocation().pathname === "/notes";
  const enabled = isActive && isGm;
  const { selectedPath, select } = useSelectedNote();
  const tree = useNoteTree({ enabled });
  const openNote = useOpenNote();
  const refresh = useRefreshNotes();
  const wasEnabled = useRef(false);
  const notes = tree.data?.notes;
  const notePaths = useMemo(() => notes?.map(note => note.path) ?? [], [notes]);

  useEffect(() => {
    if (enabled && !wasEnabled.current) void refresh();
    wasEnabled.current = enabled;
  }, [enabled, refresh]);

  const selectNote = (path: string) => {
    if (path === selectedPath) void openNote(path);
    select(path);
  };

  return (
    <div className="page-container page-container--narrow">
      <PageHeader
        title="Notes"
        actions={isGm && <Button onClick={() => void refresh()} loading={tree.isFetching}>Refresh</Button>}
      />
      {isLoading ? (
        <p className={styles.status} role="status">Loading…</p>
      ) : !isGm ? (
        <p className={styles.status}>Notes are for the GM.</p>
      ) : tree.isPending ? (
        <p className={styles.status} role="status">Loading notes…</p>
      ) : tree.isError ? (
        <p className={styles.error} role="alert">{tree.error.message}</p>
      ) : !tree.data.configured ? (
        <p className={styles.status}>Set <code>NOTES_VAULT_DIR</code> in <code>server/.env</code> to the path of your Obsidian vault, then restart the server.</p>
      ) : (
        <div className={styles.columns}>
          <NoteTree
            notes={tree.data.notes}
            truncated={tree.data.truncated}
            selectedPath={selectedPath}
            onSelect={selectNote}
          />
          <NoteView path={selectedPath} notePaths={notePaths} assetPaths={tree.data.assets} />
        </div>
      )}
    </div>
  );
};
