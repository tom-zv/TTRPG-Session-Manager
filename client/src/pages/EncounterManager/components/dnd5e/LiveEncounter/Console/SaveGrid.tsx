import { useRef, useState } from "react";
import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { answer, answerFor, matchAnswers, OUTCOMES, settle, type SaveAnswers, type SaveOutcome } from "./saveAnswers.js";
import { groupChecks, type SaveRow } from "./saveRows.js";
import styles from "../TurnDock.module.css";
import { BoardHoldNotice, useBoardHeld } from "../../Shared/BoardHold.js";

type Props = {
  rows: SaveRow[];
  version: number;
  busy: boolean;
  advance: boolean;
  suspended: boolean;
  onEdit?: () => void;
  /** `"unsent"`: nothing went out, so the draft stays as it is and no refusal is claimed.
   * `"unanswered"`: it went out and got no answer, which is no refusal either. */
  submit: (resolutions: SaveResolution[]) => Promise<boolean | "unsent" | "unanswered">;
  close: () => void;
};

const seenAs = ({ key, signature }: SaveRow) => `${key}|${signature}`;

/** A player's saves in a dialog of their own. The GM answers them in the lists of the console. */
export function SaveGrid({ rows, version, busy, advance, suspended, onEdit, submit, close }: Props) {
  const held = useBoardHeld();
  const cancel = useRef<HTMLButtonElement>(null);
  const [picks, setPicks] = useState<SaveAnswers>({});
  const [review, setReview] = useState({ version, seen: rows.map(seenAs), suspended: false });
  const [refused, setRefused] = useState<"refused" | "unanswered">();
  // A missing template map is not an empty set of checks. Hide the entire dialog
  // until we can compare the draft with the newly authorized rows.
  if (suspended) {
    if (!review.suspended) setReview({ ...review, suspended: true });
    return null;
  }
  const shown = rows.map(seenAs);
  const gone = review.seen.filter(one => !shown.includes(one)).length;
  const stale = review.suspended || !!refused || version !== review.version || !!gone || shown.length !== review.seen.length;
  // Retire invalid choices even if a later undo brings back an old revision.
  const { answers } = matchAnswers(picks, rows);
  if (answers !== picks) setPicks(answers);
  const { resolutions, later } = settle(answers, rows);
  const results: SaveResolution[] = [...resolutions,
    ...later.map(({ prompt }) => ({ pendingId: prompt.id, revision: prompt.revision, outcome: "defer" as const }))];
  const choose = (row: SaveRow, outcome?: SaveOutcome) => {
    onEdit?.();
    setPicks(answer(answers, [row], outcome));
  };
  const remaining = rows.length - results.length;
  const submitLabel = !advance ? "Save results" : !results.length ? "Defer and advance"
    : remaining ? "Resolve, defer rest and advance" : "Resolve and advance";
  const tooMany = results.length > PC_LIMITS.entries;
  return <Dialog isOpen title={advance ? "Saves before advancing" : "Resolve pending saves"}
    initialFocusRef={cancel} onClose={close} className={styles.saveDialog}>
    <div className={styles.checks}>
      <BoardHoldNotice />
      <p role="status">{results.length} of {rows.length} selected · {remaining} {advance ? "to defer" : "left open"}</p>
      {stale && <div role="alert">
        {refused === "unanswered" ? NO_ANSWER_NOTICE : refused ? "Request refused. Check the refreshed board."
          : "Board changed. Review the current checks."}
        {!!gone && ` ${gone} resolved, changed or no longer available. Unchanged choices kept.`}
        <Button size="sm" disabled={busy} onClick={() => {
          setReview({ version, seen: shown, suspended: false });
          setRefused(undefined);
        }}>Review changes</Button>
      </div>}
      {tooMany && <p role="alert">Choose at most {PC_LIMITS.entries} checks.</p>}
      {[...groupChecks(rows)].map(([key, group]) => <section key={key}>
        <div className={styles.line}><strong>{group[0].rule}</strong></div>
        {group.map(row => {
          const given = answerFor(answers, row);
          return <div key={row.key} role="group" aria-label={row.label} className={styles.line}>
            <span>{row.label}{given?.changed ? <small> · Changed</small> : row.prompt.status === "deferred" && <small> · Deferred</small>}</span>
            <div className={styles.choices}>{(["success", "failure", "later", "dismiss"] as const).map(outcome =>
              (outcome !== "later" || (!advance && row.prompt.status === "due")) &&
              <Button key={outcome} size="sm" disabled={busy} aria-pressed={given?.outcome === outcome}
                onClick={() => choose(row, given?.outcome === outcome ? undefined : outcome)}>
                {given?.outcome === outcome && <span aria-hidden="true">✓ </span>}
                {OUTCOMES[outcome]}
              </Button>)}</div>
          </div>;
        })}
      </section>)}
      <div className={styles.saveFooter}>
        <button type="button" ref={cancel} className="btn btn-secondary" onClick={close}>Cancel</button>
        <Button variant="primary" disabled={busy || held || stale || tooMany || (!advance && !results.length)}
          onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
          onClick={async () => {
            const sent = await submit(results);
            if (sent === true) close();
            else if (sent === false) setRefused("refused");
            else if (sent === "unanswered") setRefused("unanswered");
          }}>
          {submitLabel}
        </Button>
      </div>
    </div>
  </Dialog>;
}
