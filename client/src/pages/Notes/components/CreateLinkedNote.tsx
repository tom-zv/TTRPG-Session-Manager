import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { folderOf, resolveWikiTarget } from "shared/domain/notes/noteReferences.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NotesApiError } from "../api/notesApi.js";
import { useCreateNote, useNoteTree } from "../api/query/useNoteQueries.js";
import { vaultFolders } from "../services/vaultFolders.js";
import styles from "./Notes.module.css";

interface CreateLinkedNoteProps {
  /** The name the link writes; it is the new note's name and cannot be changed. */
  name: string;
  embed: boolean;
  /** The note holding the link. */
  fromPath: string;
  onCreated: (path: string) => void;
  /** Offered when something else already has the path. */
  onOpenExisting: (path: string) => void;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/** The folder of `name`'s path among the visible ones, however the link's case spells it. */
function visibleFolder(folder: string, folders: string[]): string | null {
  if (folders.includes(folder)) return folder;
  const matches = folders.filter(candidate => candidate.toLowerCase() === folder.toLowerCase());
  return matches.length === 1 ? matches[0]! : null;
}

/** Creates the note a link names but the vault does not have. Mounted only while it is asked. */
export function CreateLinkedNote({ name, embed, fromPath, onCreated, onOpenExisting, onClose, returnFocusRef }: CreateLinkedNoteProps) {
  const id = useId();
  const tree = useNoteTree({ enabled: false }).data;
  // The vault the folders were listed from; a vault switched since then refuses the create.
  const [vaultId] = useState(() => tree?.vaultId ?? null);
  const folders = vaultFolders(tree?.notes ?? [], tree?.folders);
  const slash = name.lastIndexOf("/");
  const leaf = name.slice(slash + 1);
  const fileName = leaf.endsWith(".md") ? leaf : `${leaf}.md`;
  const [chosen, setChosen] = useState(() => (folders.includes(folderOf(fromPath)) ? folderOf(fromPath) : ""));
  const fixed = slash < 0 ? null : visibleFolder(name.slice(0, slash), folders);
  const folder = slash < 0 ? chosen : fixed;
  const path = folder ? `${folder}/${fileName}` : fileName;
  const createNote = useCreateNote();
  const [failure, setFailure] = useState<{ message: string; exists: string | null } | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  // What keeps this from being created, checked before anything is sent.
  const problem = ((): string | null => {
    if (!vaultId) return "The list of notes is not loaded.";
    if (folder === null) return `“${name.slice(0, slash)}” is not a folder shown in the vault, so this note cannot be created here.`;
    const invalid = validateNotePath(path);
    if (invalid) return invalid;
    const notePaths = tree?.notes.map(note => note.path) ?? [];
    const { resolution } = resolveWikiTarget(
      embed,
      { target: name, hasHash: false },
      // Someone else may have made it since; listed twice, the name would look ambiguous.
      { notePaths: notePaths.includes(path) ? notePaths : [...notePaths, path], assetPaths: tree?.assets ?? [] },
      fromPath,
    );
    return resolution?.status === "resolved" && resolution.path === path
      ? null
      : `A link written as “${name}” would not lead to ${path}.`;
  })();

  // That the note exists stays the answer, also when the list refreshed since says something else.
  const shown = failure?.exists ? failure.message : problem ?? failure?.message;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      const created = await createNote.mutateAsync({ path, vaultId: vaultId! });
      onCreated(created.path);
    } catch (error) {
      const exists = error instanceof NotesApiError && error.status === 409 && (error.code ?? "exists") === "exists";
      setFailure({
        message: exists
          ? `${path} already exists. Nothing was changed.`
          : error instanceof Error ? error.message : "The note could not be created",
        exists: exists ? path : null,
      });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog
      isOpen
      // While the create is on its way the answer decides; closing would not take it back.
      onClose={() => { if (!inFlight.current) onClose(); }}
      title="Create note"
      returnFocusRef={returnFocusRef}
      keepScrollOnReturn
    >
      <form aria-label="Create note" className={styles.createNote} onSubmit={event => void submit(event)}>
        <p>Name: <strong>{fileName.replace(/\.md$/, "")}</strong></p>
        {slash < 0 ? (
          <label className={styles.newNoteField} htmlFor={`${id}-folder`}>
            <span>Folder</span>
            <select
              id={`${id}-folder`}
              value={chosen}
              onChange={event => {
                setChosen(event.target.value);
                setFailure(null);
              }}
            >
              <option value="">Vault root</option>
              {folders.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
        ) : fixed !== null && <p>Folder: <strong>{fixed}</strong></p>}
        {folder !== null && <p className={styles.newNotePath}>Creates <code>{path}</code></p>}
        {shown && <p className={styles.newNoteError} role="alert">{shown}</p>}
        <div className="dialog-buttons">
          <Button type="button" disabled={pending} onClick={onClose}>Cancel</Button>
          {failure?.exists ? (
            <Button type="button" variant="primary" onClick={() => onOpenExisting(failure.exists!)}>Open</Button>
          ) : (
            <Button type="submit" variant="primary" loading={pending} disabled={problem !== null}>Create</Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
