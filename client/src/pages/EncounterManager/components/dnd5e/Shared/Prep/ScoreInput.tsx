import { useEffect, useRef, useState } from "react";
import styles from "./PrepWorkspace.module.css";

/** Blank is a valid answer, and so is zero or a negative or decimal total, as the server accepts. */
export function parseScore(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const value = Number(trimmed);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed) && Number.isFinite(value) ? { ok: true, value } : { ok: false };
}

/** Why a field cannot yet be trusted to hold the score the board has. */
export type ScoreStatus = "invalid" | "edited" | "pending" | "refused" | "unanswered";

interface Props {
  label: string;
  /** Identifies this turn's field. Two turns may share a label. */
  fieldId: string;
  /** What the board holds: null while the turn is blank. */
  value: number | null;
  disabled: boolean;
  /** The quieter field of a second turn. */
  extra?: boolean;
  /** Whether the board took the change. A refusal, or no answer, leaves the typed total in the field. */
  save: (value: number | null) => Promise<boolean | "unanswered">;
  /** Enter on a field asks the host to go to the next blank turn. */
  next: (field: HTMLInputElement) => void;
  /** Tells the host which fields still differ from the board, so nothing depends on the old score. */
  report?: (fieldId: string, label: string, status: ScoreStatus | undefined) => void;
}

/**
 * One turn's score. Enter, Tab or leaving the field saves a valid total; Escape drops the change.
 * The draft survives board updates that do not change this turn's score, and survives a refusal until
 * the GM sends it again with Enter or edits it. Enter never moves on from text that is not a number.
 */
export function ScoreInput({ label, fieldId, value, disabled, extra, save, next, report }: Props) {
  const saved = value === null ? "" : String(value);
  const [draft, setDraft] = useState<string>();
  // The last total sent for this saved value. Enter followed by a blur sends once, and a refusal
  // is resent only on a deliberate Enter or after the text changed.
  const attempt = useRef<{ text: string; state: "pending" | "refused" | "unanswered" } | undefined>(undefined);
  const edited = useRef(false);
  const [, tick] = useState(0);
  const text = draft ?? saved;
  const parsed = parseScore(text);
  const trimmed = text.trim();
  const current = attempt.current?.text === trimmed ? attempt.current.state : undefined;
  let status: ScoreStatus | undefined;
  if (!parsed.ok) status = "invalid";
  else if (trimmed !== saved) status = current ?? "edited";
  useEffect(() => {
    attempt.current = undefined;
    setDraft(undefined);
  }, [saved]);
  useEffect(() => {
    report?.(fieldId, label, status);
    return () => report?.(fieldId, label, undefined);
  }, [report, fieldId, label, status]);

  function commit(explicit: boolean) {
    if (!parsed.ok || trimmed === saved) return;
    const last = attempt.current;
    if (last?.text === trimmed && (last.state === "pending" || !(explicit || edited.current))) return;
    edited.current = false;
    attempt.current = { text: trimmed, state: "pending" };
    tick(count => count + 1);
    void save(parsed.value).then(accepted => {
      if (attempt.current?.text !== trimmed) return;
      attempt.current = accepted === true ? undefined : { text: trimmed, state: accepted || "refused" };
      tick(count => count + 1);
    });
  }
  return <input type="text" inputMode="decimal" data-score-input data-extra={extra || undefined} className={styles.score} aria-label={label}
    placeholder="—" value={text} disabled={disabled} aria-invalid={status === "invalid" || status === "refused" || status === "unanswered" || undefined}
    title={status === "invalid" ? "Enter a number such as 12, −1 or 2.5, or leave it blank"
      : status === "refused" ? "The board did not take this score. Press Enter to send it again or Escape to drop it"
      : status === "unanswered" ? "No answer came. The board may have this score. Press Enter to send it again or Escape to drop it" : undefined}
    onChange={event => { edited.current = true; setDraft(event.target.value); }}
    onBlur={() => commit(false)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape" && draft !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        attempt.current = undefined;
        setDraft(undefined);
      } else if (event.key === "Enter" && !event.repeat) {
        event.preventDefault();
        // Text that is not a number stays here to be fixed.
        if (!parsed.ok) return;
        commit(true);
        next(event.currentTarget);
      }
    }} />;
}
