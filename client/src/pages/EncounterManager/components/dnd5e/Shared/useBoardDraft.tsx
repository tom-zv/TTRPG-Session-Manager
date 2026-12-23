import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import styles from "./useBoardDraft.module.css";
import { useBoardHeld } from "./BoardHold.js";

/** Why a draft ended: its request got no answer, what it was made from changed, or the board may have
 * changed out of sight. */
export type Doubt = "unanswered" | "moved" | "disconnected";

interface Rules<B, C> {
  board: B;
  /** The board cannot be changed now: the connection is down or the board is still being read. */
  offline: boolean;
  /** What the draft would do on a board, as the GM reads it. The same on a newer board needs no second look. */
  outcome: (board: B) => unknown;
  /** Whether the board already holds what a request asked for. */
  holds: (board: B, commands: readonly C[]) => boolean;
  /** What the draft was made from is no longer on the board as it was. */
  moved: boolean;
  /** Throws the draft away. The next one starts from the board shown. */
  startOver: (doubt: Doubt) => void;
  /** `answered` is false when only the board tells that the request was saved. */
  done: (answered: boolean) => void;
  apply: (version: number, commands: C[]) => Promise<boolean>;
}

/**
 * A draft reviewed against the running board and sent once. Everything it promises was read from one
 * version, so a newer board with another outcome has to be looked at first. So do newer `templates`, for a draft
 * that adds from them. After a lost answer the board
 * is read again: a draft it already holds is done, and any other starts over.
 */
export function useBoardDraft<B extends { version: number; templates?: unknown }, C>({ board, offline, outcome, holds, moved, startOver, done, apply }: Rules<B, C>) {
  const live = useContext(EffectBoard);
  // The board shown is one step behind the one being read. The draft stays as it is, and nothing is decided about it.
  const paused = useBoardHeld();
  const [failed, setFailed] = useState(false);
  // The request that is out. Without an answer it may be saved, so the board is read again before anything else.
  const [out, setOut] = useState<{ commands: C[]; reads: number; unanswered?: true }>();
  // The board could not be changed for a while. Whether its run was known tells whether it is still the same fight.
  const [away, setAway] = useState<{ known: boolean }>();
  // The board whose outcome the GM has seen.
  const [seen, setSeen] = useState(board);
  if (offline && !away) setAway({ known: live?.reads.run !== undefined });

  const steady = !out && !offline && !away;
  const newer = seen.version !== board.version || seen.templates !== board.templates;
  const changed = steady && newer && JSON.stringify(outcome(seen)) !== JSON.stringify(outcome(board));
  if (steady && newer && !changed) setSeen(board);

  const same = away?.known && seen.version === board.version;
  const returned = away && !offline && !out;
  if (returned && same) setAway(undefined);
  const landed = !!out && holds(board, out.commands);
  const reread = !offline && !paused && out?.unanswered && live && live.reads.count > out.reads;
  // The one way back from doubt: this draft ends, and the next one starts from the board shown.
  // While a request waits for its answer, a board that moved on says nothing about that request yet.
  const expired = !landed && !!(out ? reread : moved || returned && !same);
  useLayoutEffect(() => {
    if (expired) startOver(out?.unanswered ? "unanswered" : moved ? "moved" : "disconnected");
  });
  useEffect(() => {
    if (landed && out?.unanswered) done(false);
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function send(commands: C[] | null) {
    if (!commands || offline || paused || out || changed || expired) return;
    const request = { commands, reads: live?.reads.count ?? 0 };
    setOut(request);
    setFailed(false);
    const accepted = await apply(board.version, commands);
    if (!alive.current) return;
    if (accepted) return done(true);
    if (!live?.lastSendUnconfirmed()) {
      setOut(undefined);
      return setFailed(true);
    }
    setOut({ ...request, unanswered: true });
    live.reads.again();
  }

  return {
    send, changed, failed, offline,
    /** The board whose outcome the GM has seen. */
    seen,
    /** Nothing can be sent now. */
    held: offline || paused || !!out || changed,
    /** The board waits for a newer one. */
    paused,
    /** A request is out, with or without an answer. */
    out: !!out,
    unanswered: !!out?.unanswered && !landed,
    readFailed: !!live?.reads.failed,
    readAgain: () => live?.reads.again(),
    accept: () => setSeen(board),
    /** A host that keeps its choices goes on from the board shown, instead of opening a new draft on `startOver`.
     * With the board last seen, a different outcome is still to be reviewed. */
    restart: (from = board) => {
      setOut(undefined);
      setAway(undefined);
      setFailed(false);
      setSeen(from);
    },
    /** The GM changed the draft, so an earlier refusal says nothing about it. */
    edited: () => setFailed(false),
  };
}

/** What stands between the draft and sending it, in the words every reviewed change of a running fight uses. */
export function DraftDoubt({ draft, told }: { draft: Omit<ReturnType<typeof useBoardDraft>, "send" | "seen" | "restart">; told?: string }) {
  return <>
    {draft.changed && <p role="alert" className={styles.warning}>The board changed while this was open. Check the timing above.{" "}
      <button type="button" onClick={draft.accept}>Use this timing</button></p>}
    {draft.failed && <p role="alert" className={styles.warning}>Nothing was saved. Check the board and apply again.</p>}
    {draft.offline && !draft.out && <p role="status" className={styles.warning}>The board cannot be changed right now. Your draft is kept unless the board changes.</p>}
    {told && <p role="alert" className={styles.warning}>{told}</p>}
    {draft.unanswered && <p role="alert" className={styles.warning}>{draft.readFailed ? <>No answer, so it may have been saved. The board could not be read.{" "}
      <button type="button" onClick={draft.readAgain}>Read the board again</button></>
      : "No answer, so it may have been saved. Reading the board again…"}</p>}
  </>;
}
