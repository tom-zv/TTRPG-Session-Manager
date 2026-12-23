import { useState } from "react";
import styles from "./ReactionMark.module.css";
import { useBoardHeld } from "../BoardHold.js";

type Props = {
  used: boolean;
  /** Absent when the viewer may only look. A plain indicator then replaces the button. */
  onMark?: (used: boolean) => Promise<boolean>;
  /**
   * A mark whose reply was lost is locked until the board has been read again. `reading` waits for that
   * read; `failed` offers `retry`, which reads again and never marks again.
   */
  recovery?: { reading: boolean; failed: boolean; retry: () => void };
  /** Another mark of this board is in flight or being checked. */
  locked?: boolean;
};

/**
 * The personal reaction mark: a filled circle while the reaction is ready, a crossed outline once spent.
 * One tap sets the other state and nothing else: no target, credit, payment or HP change. The mark names
 * the state it will set, so a late or repeated tap can never flip it back by accident.
 */
export function ReactionMark({ used, onMark, recovery, locked = false }: Props) {
  const [pending, setPending] = useState(false);
  const held = useBoardHeld();
  const glyph = (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.glyph}>
      <circle cx="12" cy="12" r="7" className={used ? styles.spent : styles.ready} />
      {used && <path d="M4 20 20 4" className={styles.cross} />}
    </svg>
  );
  const state = used ? "spent" : "ready";
  if (!onMark) {
    return <span role="img" aria-label={`Reaction ${state}`} className={styles.indicator} data-reaction={state}>{glyph}</span>;
  }
  const mark = (
    <button type="button" className={styles.mark} data-reaction={state} aria-pressed={used} disabled={pending || locked || held}
      aria-label={`Reaction ${state}. ${used ? "Mark ready" : "Mark used"}`}
      onClick={event => {
        event.stopPropagation();
        if (pending) return;
        setPending(true);
        void onMark(!used).finally(() => setPending(false));
      }}
      onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}>
      {glyph}
    </button>
  );
  if (!recovery) return mark;
  return <>
    {mark}
    {recovery.failed
      ? <button type="button" className={styles.recovery} onClick={event => { event.stopPropagation(); recovery.retry(); }}>
        Read the board again</button>
      : <span role="status" className="visually-hidden">No answer. Reading the board again…</span>}
  </>;
}
