import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { BoardHold } from "../../../hooks/useGenericLiveEncounter.js";
import styles from "./BoardHold.module.css";

const Hold = createContext<{ hold: BoardHold; retry: () => void; retried: boolean } | undefined>(undefined);

/** Whether the board on screen waits for a newer one. Whatever sends is then disabled, and drafts stay as they are. */
export const useBoardHeld = () => useContext(Hold) !== undefined;

/** A read that comes back at once needs no words. */
const QUIET_MS = 700;

/**
 * Tells everything on the board that it is held. A control that is disabled by it loses the keyboard, so focus goes
 * back there when the newer board is in, unless it went elsewhere meanwhile.
 */
export function BoardHoldProvider({ hold, heading, children }: {
  hold: BoardHold | undefined; heading: RefObject<HTMLElement | null>; children: ReactNode;
}) {
  const [retried, setRetried] = useState(false);
  const held = !!hold;
  if (!held && retried) setRetried(false);
  const before = useRef<Element>(undefined);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (held) before.current = active && active !== document.body ? active : undefined;
    else {
      const from = before.current;
      before.current = undefined;
      if (active && active !== document.body) return;
      if (from instanceof HTMLElement && from.isConnected && !from.matches(":disabled")) from.focus({ preventScroll: true });
      else if (from) heading.current?.focus({ preventScroll: true });
    }
  }, [held, heading]);
  return <Hold value={hold && { hold, retried, retry: () => {
    setRetried(true);
    hold.retry();
  } }}>{children}</Hold>;
}

/** Why nothing can be sent now. It names no creature: the one still loading may be hidden from the reader. */
export function BoardHoldNotice() {
  const held = useContext(Hold);
  const waiting = !!held;
  const [slow, setSlow] = useState(false);
  if (slow && !waiting) setSlow(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (!held) return null;
  const { failed } = held.hold;
  if (!failed && !slow && !held.retried) return null;
  return <p role={failed ? "alert" : "status"} className={styles.notice} data-board-hold>
    <span>{failed ? "The board could not be updated." : "Updating the board… Changes paused."}</span>
    {/* It stays in place while it reads again, so the keyboard does not lose it. A press on it leaves an open draft alone. */}
    {(failed || held.retried) && <button type="button" className="btn btn-secondary" aria-disabled={!failed || undefined}
      onClick={() => { if (failed) held.retry(); }}>Retry</button>}
  </p>;
}
