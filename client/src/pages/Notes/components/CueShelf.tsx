import type { DragEvent } from "react";
import { FiInbox, FiPlus, FiX } from "react-icons/fi";
import type { FoundAction } from "shared/domain/notes/actionScanner.js";
import { Button } from "src/components/Button/Button.js";
import styles from "./CuePlacement.module.css";
import { ActionControl } from "./NoteMarkdown/ActionControl.js";

interface CueShelfProps {
  cues: FoundAction[];
  isOpen: boolean;
  editsDisabled: boolean;
  /** A cue from elsewhere is being carried and may be put here. */
  canShelve: boolean;
  isOver: boolean;
  /** One of the shelf's own cues is being carried: the note under the shelf must stay visible. */
  isGiving: boolean;
  /** The text takes the whole width, so there is no margin to float in. */
  asStrip: boolean;
  dropHandlers: {
    onDragOver: (event: DragEvent<HTMLElement>) => void;
    onDragLeave: (event: DragEvent<HTMLElement>) => void;
    onDrop: (event: DragEvent<HTMLElement>) => void;
  };
  onShelve: () => void;
  onAdd: (button: HTMLElement) => void;
  onEdit: (cue: FoundAction, button: HTMLElement) => void;
  onDelete: (cue: FoundAction) => void;
  onPickUp: (cue: FoundAction, event?: DragEvent<HTMLElement>) => void;
  onPutDown: () => void;
  onClose: () => void;
}

/**
 * The note's cues that have no place in its text. They stay in reach however far the note is
 * scrolled, play like any other cue, and can be dragged into the text and back.
 */
export function CueShelf({
  cues, isOpen, editsDisabled, canShelve, isOver, isGiving, asStrip, dropHandlers,
  onShelve, onAdd, onEdit, onDelete, onPickUp, onPutDown, onClose,
}: CueShelfProps) {
  if (!isOpen && !canShelve) return null;
  const dropZone = (
    <button type="button" className={styles.shelfDrop} data-cue-controls="" onClick={onShelve}>
      <FiInbox aria-hidden="true" />
      Put on the shelf
    </button>
  );
  if (!isOpen) {
    return <div className={styles.shelfDock} data-over={isOver || undefined} {...dropHandlers}>{dropZone}</div>;
  }
  return (
    <aside
      className={styles.shelf}
      aria-label="Cue shelf"
      data-over={isOver || undefined}
      data-giving={isGiving || undefined}
      data-strip={asStrip || undefined}
      {...dropHandlers}
    >
      <header className={styles.shelfHeader}>
        <h3 className={styles.shelfTitle}>Cue shelf</h3>
        <Button
          variant="ghost" size="sm" iconOnly icon={<FiPlus aria-hidden="true" />}
          aria-label="New cue on the shelf"
          title="New cue on the shelf"
          aria-haspopup="dialog"
          disabled={editsDisabled}
          onClick={event => onAdd(event.currentTarget)}
        />
        <Button
          variant="ghost" size="sm" iconOnly icon={<FiX aria-hidden="true" />}
          aria-label="Close cue shelf"
          title="Close cue shelf"
          onClick={onClose}
        />
      </header>
      {cues.length > 0 ? (
        <ul className={styles.shelfList}>
          {cues.map(cue => (
            <li key={cue.range.start}>
              <ActionControl
                action={{ kind: "action", ...cue }}
                editable
                editsDisabled={editsDisabled}
                onEdit={button => onEdit(cue, button)}
                onDelete={() => onDelete(cue)}
                onPickUp={event => onPickUp(cue, event)}
                onPutDown={onPutDown}
              />
            </li>
          ))}
        </ul>
      ) : !canShelve && (
        <p className={styles.shelfHint}>
          Cues kept here stay in reach while you scroll. Drag one onto a word, between words, or beside or between paragraphs.
        </p>
      )}
      {canShelve && dropZone}
    </aside>
  );
}
