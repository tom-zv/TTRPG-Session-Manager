import { useRef, useState } from "react";
import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import styles from "../TurnDock.module.css";
import { BoardHoldNotice, useBoardHeld } from "../../Shared/BoardHold.js";

export type SaveRow = {
  prompt: PendingEffect;
  label: string;
  rule: string;
  modifier?: string;
  projected: boolean;
  identity: string;
};

type Outcome = SaveResolution["outcome"];
type Props = {
  rows: SaveRow[];
  version: number;
  isGm: boolean;
  busy: boolean;
  advance: boolean;
  suspended: boolean;
  onEdit?: () => void;
  /** `"unsent"`: nothing went out, so the draft stays as it is and no refusal is claimed.
   * `"unanswered"`: it went out and got no answer, which is no refusal either. */
  submit: (resolutions: SaveResolution[]) => Promise<boolean | "unsent" | "unanswered">;
  close: () => void;
};

export function saveRule({ save, reason }: PendingEffect, concentrationLoss = true) {
  const result = reason === "concentration" ? (concentrationLoss ? "Failure ends concentration" : "Failure does not end concentration")
    : save.onSuccess === "endApplication" ? "Success ends the whole application"
    : save.onSuccess === "endRecipient" ? "Success ends this target’s effect" : "Manual result";
  return `${save.ability.toUpperCase()} DC ${save.dc ?? "manual"} · ${result}`;
}

export function groupChecks(rows: SaveRow[]) {
  const groups = new Map<string, SaveRow[]>();
  for (const row of rows) {
    const { applicationId, reason, save, status } = row.prompt;
    const key = JSON.stringify([applicationId, reason, save, status]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return groups;
}

export function SaveGrid({ rows, version, isGm, busy, advance, suspended, onEdit, submit, close }: Props) {
  const held = useBoardHeld();
  const cancel = useRef<HTMLButtonElement>(null);
  const [picks, setPicks] = useState(new Map<string, Outcome>());
  const [review, setReview] = useState({ version, identities: rows.map(r => r.identity), suspended: false });
  const [refused, setRefused] = useState<"refused" | "unanswered">();
  // A missing template map is not an empty set of checks. Hide the entire dialog
  // until we can compare the draft with the newly authorized rows.
  if (suspended) {
    if (!review.suspended) setReview({ ...review, suspended: true });
    return null;
  }
  const identities = new Set(rows.map(r => r.identity));
  const gone = review.identities.filter(key => !identities.has(key)).length;
  const stale = review.suspended || !!refused || version !== review.version || !!gone || identities.size !== review.identities.length;
  // Retire invalid choices even if a later undo brings back an old revision.
  if (Array.from(picks.keys()).some(key => !identities.has(key))) {
    setPicks(new Map([...picks].filter(([key]) => identities.has(key))));
  }
  const results = rows.flatMap(({ prompt, identity }) => {
    const outcome = picks.get(identity);
    return outcome ? [{ pendingId: prompt.id, revision: prompt.revision, outcome }] : [];
  });
  const choose = (group: SaveRow[], outcome?: Outcome) => {
    onEdit?.();
    const next = new Map(picks);
    for (const { identity } of group) {
      if (outcome) next.set(identity, outcome);
      else next.delete(identity);
    }
    setPicks(next);
  };
  const remaining = rows.length - results.length;
  const submitLabel = !advance ? "Resolve selected" : !results.length ? "Defer and advance"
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
          setReview({ version, identities: [...identities], suspended: false });
          setRefused(undefined);
        }}>Review changes</Button>
      </div>}
      {tooMany && <p role="alert">Choose at most {PC_LIMITS.entries} checks.</p>}
      {[...groupChecks(rows)].map(([key, group]) => <section key={key}>
        <div className={styles.line}>
          <strong>{group[0].rule}</strong>
          {isGm && group.length > 1 && <>
            <Button size="sm" disabled={busy} onClick={() => choose(group, "failure")}>All fail</Button>
            <Button size="sm" disabled={busy} onClick={() => choose(group, "success")}>All succeed</Button>
            <Button size="sm" disabled={busy} onClick={() => choose(group)}>Clear</Button>
          </>}
        </div>
        {group.map(row => {
          const { label, identity, modifier, prompt } = row;
          const choice = picks.get(identity);
          return <div key={identity} role="group" aria-label={label} className={styles.line}>
            <span>{label} {modifier && <strong>{modifier}</strong>}
              <small> · {row.projected ? "Turn end" : prompt.status} · occurrence {prompt.occurrenceId}</small>
            </span>
            {(["failure", "success", "dismiss", "defer"] as const).map(outcome =>
              (outcome !== "defer" || (!advance && prompt.status === "due")) &&
              <Button key={outcome} size="sm" disabled={busy} aria-pressed={choice === outcome}
                onClick={() => choose([row], choice === outcome ? undefined : outcome)}>
                {choice === outcome && <span aria-hidden="true">✓ </span>}
                {{ failure: "Fail", success: "Succeed", dismiss: "Dismiss", defer: "Defer" }[outcome]}
              </Button>)}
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
