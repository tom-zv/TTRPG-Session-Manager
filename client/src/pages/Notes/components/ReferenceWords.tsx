import { useId, useRef, useState, type RefObject } from "react";
import type { CompendiumReference } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { nameReference } from "./NoteMarkdown/CompendiumReference.js";
import styles from "./PictureDescription.module.css";

interface ReferenceWordsProps {
  reference: CompendiumReference;
  initial: string;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Writes the words and closes this, or gives the reason why not. */
  onSave: (words: string) => string | null;
  onClose: () => void;
}

/** Asks for the words of the note that refer to a record. */
export function ReferenceWords({ reference, initial, returnFocusRef, onSave, onClose }: ReferenceWordsProps) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog isOpen onClose={onClose} title="Edit words" className={styles.dialog} initialFocusRef={field} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); setError(onSave(text)); }}>
        <label htmlFor={id}>Words for {nameReference(reference)}</label>
        <input
          ref={field}
          id={id}
          autoComplete="off"
          value={text}
          onChange={event => { setText(event.target.value); setError(null); }}
        />
        {error && <p className={styles.error} role="alert">{error}. Nothing was changed.</p>}
        <div className={styles.footer}>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm">Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
