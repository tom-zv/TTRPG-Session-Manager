import { useRef } from "react";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EndedEffect, MoveConsequences } from "shared/domain/encounters/dnd5e/combat/graveMove.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { useBoardHeld } from "../Shared/BoardHold.js";
import { preventRepeatedEnter } from "../Shared/HpEditor.js";
import { possessive } from "../Shared/Menus/sharedTurns.js";
import { combatantName, turnLabel } from "../Shared/turnText.js";
import type { GraveDesk } from "./useGraveDesk.js";
import styles from "./Grave.module.css";

const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? "" : one === "success" ? "es" : "s"}`;

/** Each change by name, from the board the move was judged on. */
export function moveLines(judged: DnD5eEncounter, id: number, changes: MoveConsequences | null): string[] {
  if (!changes) return [];
  const { turn, effects, concentration, checks, deathSaves, hp } = changes;
  const name = combatantName(judged, id);
  const slot = ({ id: slotId, memberIds }: NonNullable<typeof turn>["ended"]) =>
    turnLabel(rosterState({ ...judged, entityStates: judged.entities }).roster.groups, judged.entities, slotId, memberIds);
  const from = ({ source }: EndedEffect) => typeof source === "number" ? ` from ${combatantName(judged, source)}` : "";
  return [
    hp !== undefined && `${name} still has ${hp} HP.`,
    deathSaves && `${possessive(name)} death saves are not finished: ${count(deathSaves.successes, "success")} and ${count(deathSaves.failures, "failure")}.`,
    turn && `The turn of ${slot(turn.ended)} ends now. ${turn.round ? `Round ${turn.round} begins. ` : ""}${turn.next ? `${slot(turn.next)} acts next.` : "Nobody is left to act."}`,
    ...effects.map(effect => `${effect.name}${from(effect)} ends for ${[...new Set(effect.instanceIds)].map(other => combatantName(judged, other)).join(", ")}.`),
    concentration && `${possessive(name)} concentration ends.`,
    checks > 0 && `${count(checks, "check")} ${name} still owes will be dropped.`,
  ].filter(line => typeof line === "string");
}

/** What a manual move changes besides the place, asked before it is sent. It starts on Cancel. */
export function MoveReview({ desk }: { desk: GraveDesk }) {
  const held = useBoardHeld();
  const cancel = useRef<HTMLButtonElement>(null);
  const { review } = desk;
  if (!review) return null;
  const { judged, id, changes, status, why } = review;
  const name = combatantName(judged, id);
  const lines = moveLines(judged, id, changes);
  return (
    <Dialog isOpen onClose={review.cancel} title={`Move ${name} to the Grave?`} initialFocusRef={cancel}>
      <div className={styles.review} onKeyDown={preventRepeatedEnter}>
        {why && <p role="status">{why}</p>}
        {lines.length ? <ul>{lines.map(line => <li key={line}>{line}</li>)}</ul> : <p>Nothing else changes.</p>}
        {held ? <p role="status">The board is updating. Nothing is sent meanwhile.</p>
          : status === "sending" ? null
          : status === "unconfirmed" && !review.canRejudge ? <p role="alert">{NO_ANSWER_NOTICE}{" "}
            {review.readFailed ? <>The board could not be read again. <button type="button" onClick={desk.readAgain}>Read the board again</button></> : "Reading the board again…"}</p>
          : status === "refused" && !review.canRejudge ? <p role="alert">{name} was not moved.{" "}
            {review.readFailed ? <button type="button" onClick={desk.readAgain}>Read the board again</button> : "Reading the board again…"}</p>
          : review.canRejudge ? <p role="alert">{status === "unconfirmed" ? `No answer came, and ${name} is not in the Grave. `
            : status === "refused" ? `${name} was not moved. ` : ""}{review.outdated && "The board changed. "}
            <button type="button" onClick={() => { review.rejudge(); cancel.current?.focus(); }}>Review current board</button></p>
          : status === "unsent" ? <p role="alert">Not sent. The connection was down.</p>
          : !review.ready && <p role="status">The board cannot be changed right now.</p>}
        <div className="dialog-buttons">
          <Button ref={cancel} disabled={status === "sending"} onClick={event => { if (event.detail < 2) review.cancel(); }}>Cancel</Button>
          <Button variant="danger" disabled={held || review.blocked} onClick={event => { if (event.detail < 2) review.confirm(); }}>
            {status === "sending" ? "Moving…" : "Move to Grave"}</Button>
        </div>
      </div>
    </Dialog>
  );
}
