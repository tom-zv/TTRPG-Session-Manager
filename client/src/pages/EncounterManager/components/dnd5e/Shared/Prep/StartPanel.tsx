import { Button } from "src/components/Button/Button.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import type { ScoreStatus } from "./ScoreInput.js";
import type { UnsavedField } from "./useInitiativeEntry.js";
import type { useStartFlow } from "./useStartFlow.js";
import styles from "./PrepWorkspace.module.css";
import { useBoardHeld } from "../BoardHold.js";

interface Props {
  flow: ReturnType<typeof useStartFlow>;
  /** The board players see now, or null while they wait. */
  playersSee: { id: number; name: string } | null;
  thisName: string;
  encounterId: number;
  /** Names of opening turns that have no score. */
  blanks: string[];
  openingTurns: number;
  busy: boolean;
  /** Turns whose typed score the board does not hold yet. Start would use the old one. */
  unsaved: ReadonlyMap<string, UnsavedField>;
  editScores: () => void;
}

/** Start, the boards it connects and everything that can stand between the GM and round 1. */
export function StartPanel({ flow, playersSee, thisName, encounterId, blanks, openingTurns, busy, unsaved, editScores }: Props) {
  const { state } = flow;
  const paused = useBoardHeld();
  const same = playersSee?.id === encounterId;
  const locked = state.kind === "sending" || state.kind === "reconciling" || state.kind === "started";
  const empty = openingTurns === 0;
  // Nothing may Start, with or without blanks, on a score that is still being saved or was not taken.
  const held = busy || paused || unsaved.size > 0;
  const reasons: Record<ScoreStatus, string> = {
    invalid: "is not a number", edited: "is not saved yet", pending: "is being saved", refused: "was not taken by the board", unanswered: "got no answer",
  };
  const destination = same ? `Players already see ${thisName}.`
    : playersSee ? `Players see ${playersSee.name}. Start round 1 switches them to ${thisName}.`
      : `Players are waiting. Start round 1 shows them ${thisName}.`;
  return <section aria-label="Start" className={styles.start}>
    {unsaved.size > 0 && <p role="status">{[...unsaved.values()].map(({ label, status }) => `${label} ${reasons[status]}`).join(". ")}.
      {" "}Fix it, or press Escape in the field to drop it, before starting.</p>}
    {state.kind === "asking" && <div role="alertdialog" aria-label="Start with blank scores" className={styles.ask}>
      <p>{blanks.length} opening {blanks.length === 1 ? "turn has" : "turns have"} no score: {blanks.join(", ")}. They act after every scored turn.</p>
      <div>
        <button type="button" onClick={() => { flow.cancel(); editScores(); }}>Edit scores</button>
        <button type="button" className={styles.begin} disabled={held} onClick={flow.startWithBlanks}>Start with blanks</button>
      </div>
    </div>}
    {state.kind === "refused" && <div role="alert">
      <p>Start was refused. Setup, scores, tie order and starting HP are unchanged.</p>
      {state.notes.map(note => <p key={note}>{note}</p>)}
    </div>}
    {state.kind === "reconciling" && <div role="alert">
      <p>{NO_ANSWER_NOTICE}</p>
      <Button size="sm" onClick={() => void flow.recheck()}>Check the board</Button>
    </div>}
    {state.kind === "notApplied" && <p role="status">The board is still in setup, so that Start did not apply. Review the scores and Start again.</p>}
    {state.kind === "ended" && <p role="status">Setup has ended on the board. It will show round 1 or the new phase once it refreshes.</p>}
    <div className={styles.bar}>
      <p role="status"><strong>{destination}</strong> <small>They stay on their current board until Start succeeds.</small></p>
      <button type="button" className={styles.begin} disabled={empty || held || locked || state.kind === "ended"}
        title={empty ? "Add at least one opening combatant before starting" : "Begin round 1"}
        onClick={flow.begin}>{state.kind === "sending" ? "Starting…" : "Start round 1"}</button>
    </div>
  </section>;
}
