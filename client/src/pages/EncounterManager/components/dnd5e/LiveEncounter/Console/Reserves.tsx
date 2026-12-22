import { useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { Button } from "src/components/Button/Button.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { hasExtraTurn } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { forecastChange } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { scoresOf, secondTurnReturn } from "../../Shared/turnText.js";
import { boardFacts } from "../../Shared/Menus/sharedTurns.js";
import { rosterSlots } from "../../Shared/GroupRow.js";
import { memberLabel } from "../../Shared/Effects/useEffectPicker.js";
import styles from "../../Shared/Prep/Prep.module.css";

export interface PlacementProps {
  encounter: DnD5eEncounter;
  apply: (version: number, command: RosterRequest) => Promise<boolean>;
  /** Whether the last request got no answer, which a refusal does not mean. */
  unanswered?: () => boolean;
}

export function Reserves({ encounter, apply, unanswered }: PlacementProps) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const active = board.initiativeOrder[board.currentTurn];
  const canInsert = board.phase === "running" && active !== undefined;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"refused" | "unanswered">();
  async function move(command: RosterRequest) {
    setBusy(true);
    setFailed(undefined);
    try {
      if (!await apply(board.version, command)) setFailed(unanswered?.() ? "unanswered" : "refused");
    } finally {
      setBusy(false);
    }
  }
  const members = encounter.entities.filter(m => !m.inGrave);
  const facts = boardFacts(encounter.entities);
  function slots(reserve: boolean) {
    return rosterSlots(members.filter(m => !!m.inReserve === reserve), board.roster.groups)
      .map(slot => <Placement key={[reserve, slot.group?.id, ...slot.members.map(m => m.instanceId)].join("/")}
        slot={slot} board={board} facts={facts} reserve={reserve} canInsert={canInsert} move={move} />);
  }
  const waiting = slots(true);
  return <fieldset className={styles.stack} disabled={busy}>
    {failed && <p role="alert">{failed === "unanswered" ? NO_ANSWER_NOTICE
      : "Placement refused. Check the current roster before trying again."}</p>}
    {waiting.length ? <>
      <small>Effects pause in reserve. Passed turns wait until next round.
        {canInsert && " Act next inserts one turn after the current turn finishes."}</small>
      {waiting}
    </> : <p>No reserves waiting.</p>}
    <details className={styles.card}>
      <summary>Return active members to reserve</summary>
      {slots(false)}
    </details>
  </fieldset>;
}

function Placement({ slot: { group, members }, board, facts, reserve, canInsert, move }: {
  slot: ReturnType<typeof rosterSlots>[number];
  board: RosterState;
  facts: ReturnType<typeof boardFacts>;
  reserve: boolean;
  canInsert: boolean;
  move: (command: RosterRequest) => void;
}) {
  const [excluded, setExcluded] = useState<number[]>([]);
  const [hidden, setHidden] = useState(members.some(m => m.hidden));
  const memberIds = members.map(m => m.instanceId).filter(id => !excluded.includes(id));
  const first = members[0];
  // A combatant with two turns returns once with both, on normal timing.
  const two = !group && hasExtraTurn(board, [first.instanceId]);
  const returning = two && reserve && board.phase === "running" ? secondTurnReturn(board,
    forecastChange(board, { type: "deploy", memberIds: [first.instanceId], hidden, timing: "normal" }, facts), first.instanceId) : null;
  const deploy = (timing: "normal" | "actNext") => move({ type: "deploy", memberIds, hidden, timing });
  return <fieldset className={styles.card}>
    <legend>{group?.name ?? memberLabel(first, true)} · Initiative {two ? scoresOf(board, first.instanceId).join(" and ")
      : first.initiativeEntered ? first.initiative : "missing"}</legend>
    <div className={styles.row}>
      {members.map(member => {
        const id = member.instanceId;
        return <label key={id}>
          <input type="checkbox" checked={!excluded.includes(id)} onChange={event =>
            setExcluded(event.target.checked ? excluded.filter(value => value !== id) : [...excluded, id])} />
          {memberLabel(member, true)} #{id} · {member.currentHp} HP{member.hidden && " · Hidden"}
        </label>;
      })}
    </div>
    {returning && <p className={styles.returning}><strong>{returning.first}</strong>
      {returning.why} Deploy once with both scores. Act next is unavailable for two turns.</p>}
    <div className={styles.row}>
      {reserve ? <>
        <label><input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} />Deploy hidden</label>
        <Button size="sm" disabled={!memberIds.length} onClick={() => deploy("normal")}>Deploy {memberIds.length}</Button>
        {canInsert && !two && <Button size="sm" disabled={!memberIds.length} onClick={() => deploy("actNext")}>Act next</Button>}
      </> : <Button size="sm" disabled={!memberIds.length}
        onClick={() => move({ type: "park", memberIds })}>Return {memberIds.length} to reserve</Button>}
    </div>
  </fieldset>;
}
