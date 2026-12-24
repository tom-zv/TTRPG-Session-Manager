import { useEffect, useRef, useState } from "react";
import type { FieldParse } from "../fieldSpec.js";
import type { SheetEditApi } from "../SheetEditContext.js";

/**
 * A live field's typed text and message. Text that is not applied yet is kept in the editor buffer
 * with the field's pure read and parse, so a remount restores it and Save can still apply it.
 */
export function useLiveBuffer<Draft, Modes>(
  edit: SheetEditApi<Draft, Modes>,
  id: string,
  bufferKey: string,
  read: (draft: Draft, modes: Modes) => string | undefined,
  parse: (text: string, draft: Draft, modes: Modes) => FieldParse<Draft, Modes>,
) {
  const { buffer } = edit;
  const value = read(edit.draft, edit.modes) ?? "";
  const [restored] = useState(() => buffer?.restoreLive(bufferKey));
  const [text, setText] = useState(restored?.text ?? value);
  const [error, setError] = useState<string | null>(restored?.error ?? null);
  // Undo, Redo or another field's commit changes the value: show the new one.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setText(value);
    setError(null);
  }
  // Text applied without this field (a presentation switch, Save) can fail while it is mounted:
  // the buffer then holds the message for this text, and the field shows and announces it.
  const kept = buffer?.restoreLive(bufferKey);
  const keptError = kept && kept.text === text ? kept.error : null;
  const [seenKeptError, setSeenKeptError] = useState(keptError);
  if (keptError !== seenKeptError) {
    setSeenKeptError(keptError);
    if (keptError !== null) setError(keptError);
  }
  // The buffer keeps the latest pure read and parse; they take the draft as an argument.
  const fieldRef = useRef({ read, parse });
  useEffect(() => {
    fieldRef.current = { read, parse };
  });

  useEffect(() => {
    if (text === value && error === null) {
      buffer?.forgetLive(bufferKey);
      return;
    }
    buffer?.keepLive(bufferKey, {
      text,
      error,
      id,
      base: value,
      read: (draft, modes) => fieldRef.current.read(draft as Draft, modes as Modes),
      parse: (typed, draft, modes) => fieldRef.current.parse(typed, draft as Draft, modes as Modes) as FieldParse<unknown, unknown>,
    });
  }, [buffer, bufferKey, id, text, value, error]);

  return { value, text, setText, error, setError };
}
