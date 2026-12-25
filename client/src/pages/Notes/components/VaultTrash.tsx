import { FiTrash2 } from "react-icons/fi";
import type { NoteEntrySummaryDTO, NoteOperationLinkDTO, NoteTrashEntryDTO } from "shared/DTO/notes/types.js";
import { folderOf, nameOf } from "shared/domain/notes/noteReferences.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useNoteTrash } from "../api/query/useNoteQueries.js";
import { useVaultOperationForm, type VaultFormProps } from "../hooks/useVaultOperationForm.js";
import { count, formatSize, formatTime } from "../services/vaultText.js";
import { Issues, LinkList } from "./VaultIssues.js";
import moveStyles from "./VaultMove.module.css";
import styles from "./VaultTrash.module.css";

/** What the GM asked to remove, or to bring back from the trash. */
export type TrashRequest =
  | { how: "trash"; sources: string[] }
  | { how: "restore"; entryId: string; path: string };

const title = (path: string) => nameOf(path).replace(/\.md$/, "");

/** "12 notes, 3 images", or "empty". */
function contentsText({ notes, images, others, folders }: NoteEntrySummaryDTO): string {
  const parts = [
    notes > 0 && count(notes, "note"),
    images > 0 && count(images, "image"),
    others > 0 && count(others, "other file"),
    folders > 0 && count(folders, "folder"),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "empty";
}

const KIND_TEXT = { note: "Note", image: "Image", file: "File", folder: "Folder" } as const;

/** The broken links by the note they stand in, the notes in the order they came. */
function LinksByNote({ links }: { links: NoteOperationLinkDTO[] }) {
  const byNote = Map.groupBy(links, link => link.path);
  return (
    <ul className={styles.linkedNotes}>
      {[...byNote].map(([path, inNote]) => (
        <li key={path}>
          <details>
            <summary>{path}: {count(inNote.length, "link")}</summary>
            <LinkList links={inNote} />
          </details>
        </li>
      ))}
    </ul>
  );
}

interface TrashFormProps extends VaultFormProps {
  request: TrashRequest;
  problems: string[];
}

/** Shows what goes to the trash or comes back and which links that concerns, and starts it. */
export function TrashForm(props: TrashFormProps) {
  const { request, problems, fieldRef, onClose } = props;
  const isRestore = request.how === "restore";
  const check = useVaultOperationForm(
    props,
    request.how === "restore" ? { kind: request.how, entryId: request.entryId } : { kind: request.how, sources: request.sources },
    // The request says all there is to ask.
    problems.length === 0,
  );
  const { plan, blockers, isReady } = check;

  const links = plan?.links ?? [];
  const linkingNotes = new Set(links.map(link => link.path)).size;
  return (
    <div className={moveStyles.body}>
      <ul className={moveStyles.things}>
        {plan && plan.entries.length > 0
          ? plan.entries.map(entry => (
            <li key={entry.path}>
              {KIND_TEXT[entry.kind]} <code>{entry.path}</code>{entry.kind === "folder" && `: ${contentsText(entry)}`}
            </li>
          ))
          : (isRestore ? [request.path] : request.sources).map(path => <li key={path}><code>{path}</code></li>)}
      </ul>
      <Issues tone="danger" title="The trash cannot be used yet" issues={problems.map(message => ({ message, links: [] }))} />
      <div className={moveStyles.plan} role="status">
        {check.isChecking && <p>Checking the links…</p>}
        {isReady && !isRestore && (links.length === 0
          ? <p>No other note links to it.</p>
          : <p>{count(links.length, "link")} in {count(linkingNotes, "note")} will be broken until you restore it.</p>)}
        {isReady && isRestore && links.length > 0 && <p>{count(links.length, "link")} in {count(linkingNotes, "note")} will work again.</p>}
      </div>
      {!isRestore && links.length > 0 && <LinksByNote links={links} />}
      {blockers.length > 0 && <div role="alert"><Issues tone="danger" title="This cannot be done" issues={blockers} /></div>}
      <Issues tone="warning" title="Look at this first" issues={plan?.warnings ?? []} />
      {check.error && <p className={moveStyles.refusal} role="alert">{check.error}</p>}
      <div className="dialog-buttons">
        <Button ref={element => { fieldRef.current = element; }} onClick={onClose}>Cancel</Button>
        <Button
          variant={isRestore ? "primary" : "danger"}
          loading={check.isBusy}
          disabled={problems.length > 0}
          onClick={check.submit}
        >
          {isReady || check.isChecking ? (isRestore ? "Restore" : "Move to trash") : "Check again"}
        </Button>
      </div>
    </div>
  );
}

// The refreshed list can arrive after the restore dialog has returned focus to this row.
function keepFocusInTrash(row: HTMLLIElement | null) {
  if (!row) return;
  return () => {
    if (!row.contains(document.activeElement)) return;
    const dialog = row.closest<HTMLElement>('[role="dialog"]');
    queueMicrotask(() => {
      if (!dialog?.isConnected || document.activeElement !== document.body) return;
      (dialog.querySelector("button") ?? dialog).focus();
    });
  };
}

function TrashRow({ entry, onRestore }: { entry: NoteTrashEntryDTO; onRestore: () => void }) {
  const { path, kind, trashedAt, bytes, linkedFrom } = entry;
  const folder = folderOf(path);
  const headingId = `trash-${entry.id}`;
  return (
    <li ref={keepFocusInTrash} className={styles.entry} aria-labelledby={headingId}>
      <div className={styles.info}>
        <span className={styles.name} id={headingId}>{title(path)}</span>
        <span className={styles.meta}>{folder ? `from ${folder}` : "from the vault root"}</span>
        <span className={styles.meta}>
          {kind === "folder" ? `Folder: ${contentsText(entry)}` : KIND_TEXT[kind]}, {formatSize(bytes)}
          {linkedFrom > 0 && `, linked from ${count(linkedFrom, "note")}`}
        </span>
        <time className={styles.meta} dateTime={trashedAt}>{formatTime(trashedAt)}</time>
      </div>
      <Button size="sm" aria-haspopup="dialog" aria-describedby={headingId} onClick={onRestore}>Restore</Button>
    </li>
  );
}

interface VaultTrashProps {
  vaultId: string | null;
  isOpen: boolean;
  /** Why the trash cannot be used. */
  problems: string[];
  onClose: () => void;
  onRestore: (request: TrashRequest) => void;
}

/** What was removed from the vault, to be restored one by one. */
export function VaultTrash({ vaultId, isOpen, problems, onClose, onRestore }: VaultTrashProps) {
  const isUsable = problems.length === 0;
  const trash = useNoteTrash(vaultId, { enabled: isOpen && isUsable });
  const data = trash.data?.vaultId === vaultId ? trash.data : undefined;
  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Trash" className={styles.dialog}>
      <div className={moveStyles.body}>
        <p className={moveStyles.hint}>Nothing is deleted for good. What you remove is kept in the backup folder, outside the vault.</p>
        <Issues tone="danger" title="The trash cannot be used yet" issues={problems.map(message => ({ message, links: [] }))} />
        {isUsable && trash.isPending && <p className={moveStyles.hint} role="status">Loading…</p>}
        {trash.isError && (
          <p className={moveStyles.refusal} role="alert">{trash.error.message} <Button size="sm" onClick={() => void trash.refetch()}>Retry</Button></p>
        )}
        {data && data.unreadable > 0 && (
          <Issues tone="warning" title="Not everything can be shown" issues={[{
            message: `The record of ${count(data.unreadable, "entry", "entries")} cannot be read. The files are still in the backup made before the removal`, links: [],
          }]} />
        )}
        {isUsable && data?.entries.length === 0 && (
          <EmptyState compact headingLevel={3} icon={<FiTrash2 />} title="The trash is empty">
            <p>Right-click a note, image or folder and choose Move to trash.</p>
          </EmptyState>
        )}
        {isUsable && data && data.entries.length > 0 && (
          <ul className={styles.list} aria-label="Trash, newest first">
            {data.entries.map(entry => (
              <TrashRow key={entry.id} entry={entry} onRestore={() => onRestore({ how: "restore", entryId: entry.id, path: entry.path })} />
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
