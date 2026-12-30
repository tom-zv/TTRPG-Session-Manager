import { useRef, useState } from "react";
import styles from "./ReactionMark.module.css";
import { useBoardHeld } from "../BoardHold.js";
import { useReactionPreview, type NamedReactionList } from "../Reactions/useReactionPreview.js";

type Props = {
  used: boolean;
  /** A temporary block prevents spending, but the spent mark can still be cleared. */
  restriction?: string;
  /** Absent when the viewer may only look. A plain indicator then replaces the button. */
  onMark?: (used: boolean) => Promise<boolean>;
  /**
   * A mark whose reply was lost is locked until the board has been read again. `reading` waits for that
   * read; `failed` offers `retry`, which reads again and never marks again.
   */
  recovery?: { reading: boolean; failed: boolean; retry: () => void };
  /** Another mark of this board is in flight or being checked. */
  locked?: boolean;
  /** The reactions this viewer may read by name. The mark is then a diamond with a preview. */
  named?: NamedReactionList;
  /** A diamond without a preview, where the reactions themselves stand below it. */
  diamond?: boolean;
};

/**
 * A filled mark is ready, a dash means blocked and a slash means spent.
 * One tap sets the other state and nothing else: no target, credit, payment or HP change. The mark names
 * the state it will set, so a late or repeated tap can never flip it back by accident.
 */
export function ReactionMark({ used, restriction, onMark, recovery, locked = false, named, diamond }: Props) {
  const [pending, setPending] = useState(false);
  const held = useBoardHeld();
  const markRef = useRef<HTMLButtonElement>(null);
  const status = restriction ?? (used ? "Reaction used" : undefined);
  const { host, mark: previewed, press, preview } = useReactionPreview(named, status, markRef);
  const blocked = !!restriction && !used;
  const shape = used || blocked ? styles.spent : styles.ready;
  const glyph = (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.glyph}>
      {named || diamond ? <path d="M12 3 21 12 12 21 3 12Z" className={shape} /> : <circle cx="12" cy="12" r="7" className={shape} />}
      {blocked && <path d="M8 12h8" className={styles.cross} />}
      {used && <path d="M4 20 20 4" className={styles.cross} />}
    </svg>
  );
  const state = used ? "spent" : blocked ? "blocked" : "ready";
  const label = restriction ? used ? "Reaction spent and blocked" : restriction : `Reaction ${state}`;
  const action = used ? restriction ? ". Clear mark" : ". Mark ready" : blocked ? "" : ". Mark used";
  if (!onMark && !named) {
    return <span role="img" title={restriction} aria-label={label} className={styles.indicator} data-reaction={state}>{glyph}</span>;
  }
  return (
    <span className={styles.host} {...host}>
      {onMark
        ? <button ref={markRef} type="button" className={styles.mark} data-reaction={state} aria-pressed={used} disabled={pending || locked || held || (blocked && !named)}
          aria-disabled={blocked || undefined} title={restriction} aria-label={label + action} {...previewed}
          onClick={event => {
            event.stopPropagation();
            // Keep the diamond focusable for keyboard inspection even when it cannot spend.
            if (blocked) return;
            press();
            // The second press of a double-click would set the mark back.
            if (pending || event.detail > 1) return;
            setPending(true);
            void onMark(!used).finally(() => setPending(false));
          }}
          onKeyDown={event => {
            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
            previewed?.onKeyDown(event);
          }}>
          {glyph}
        </button>
        : <button ref={markRef} type="button" className={styles.indicator} data-reaction={state} title={restriction} aria-label={label} {...previewed}
          onClick={event => { event.stopPropagation(); press(); }}>
          {glyph}
        </button>}
      {recovery && (recovery.failed
        ? <button type="button" className={styles.recovery} onClick={event => { event.stopPropagation(); recovery.retry(); }}>
          Read the board again</button>
        : <span role="status" className="visually-hidden">No answer. Reading the board again…</span>)}
      {preview}
    </span>
  );
}
