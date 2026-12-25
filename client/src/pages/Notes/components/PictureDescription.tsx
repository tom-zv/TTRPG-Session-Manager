import { useId, useRef, useState, type RefObject } from "react";
import { nameOf } from "shared/domain/notes/noteReferences.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import styles from "./PictureDescription.module.css";

interface PictureDescriptionProps {
  /** The picture's vault path. */
  path: string;
  initial: string;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Writes the description and closes this, or gives the reason why not. */
  onSave: (description: string) => string | null;
  onClose: () => void;
}

/** Asks for the words a picture has in this note. An empty text takes them away. */
export function PictureDescription({ path, initial, returnFocusRef, onSave, onClose }: PictureDescriptionProps) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog isOpen onClose={onClose} title="Edit description" className={styles.dialog} initialFocusRef={field} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); setError(onSave(text)); }}>
        <label htmlFor={id}>Description of {nameOf(path)}</label>
        <input
          ref={field}
          id={id}
          autoComplete="off"
          value={text}
          aria-describedby={`${id}-hint`}
          onChange={event => { setText(event.target.value); setError(null); }}
        />
        <p id={`${id}-hint`} className={styles.hint}>Read out in place of the picture. Leave it empty for none.</p>
        {error && <p className={styles.error} role="alert">{error}. Nothing was changed.</p>}
        <div className={styles.footer}>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm">Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
