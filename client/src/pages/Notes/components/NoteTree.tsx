import { useId, useMemo, useState, type ReactElement } from "react";
import type { NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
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

type NoteTreeProps = {
  notes: NoteTreeEntryDTO[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  truncated: boolean;
};

export function NoteTree({ notes, selectedPath, onSelect, truncated }: NoteTreeProps) {
  const filterId = useId();
  const [filter, setFilter] = useState("");
  const root = useMemo(() => groupNotes(notes), [notes]);
  const search = filter.toLowerCase();

  const renderNote = ({ path }: NoteTreeEntryDTO, showFolder = false) => {
    const name = fileName(path);
    const separator = path.lastIndexOf("/");
    const folder = showFolder && separator !== -1 ? path.slice(0, separator) : "";
    return (
      <li key={path}>
        <button
          type="button"
          className={styles.noteButton}
          aria-label={folder ? `${name}, ${folder}` : undefined}
          aria-current={selectedPath === path ? "true" : undefined}
          onClick={() => onSelect(path)}
        >
          {name}
          {folder && <span className={styles.noteFolder}>{folder}</span>}
        </button>
      </li>
    );
  };

  const renderFolder = (folder: Folder): ReactElement => (
    <ul className={styles.entries}>
      {[...folder.folders].map(([name, child]) => (
        <li key={name}>
          <details className={styles.folder}>
            <summary>{name}</summary>
            {renderFolder(child)}
          </details>
        </li>
      ))}
      {folder.notes.map(note => renderNote(note))}
    </ul>
  );

  const matches = search ? notes.filter(({ path }) => fileName(path).toLowerCase().includes(search)) : notes;

  return (
    <section className={styles.finder} aria-label="Vault notes">
      <label htmlFor={filterId}>Filter notes</label>
      <input id={filterId} type="search" value={filter} onChange={event => setFilter(event.target.value)} />
      {truncated && <p className={styles.status}>Showing the first 5000 notes.</p>}
      {matches.length === 0 ? (
        <p className={styles.status}>{search ? "No matching notes." : "No notes in the vault."}</p>
      ) : search ? (
        <ul className={styles.entries}>{matches.map(note => renderNote(note, true))}</ul>
      ) : renderFolder(root)}
    </section>
  );
}
