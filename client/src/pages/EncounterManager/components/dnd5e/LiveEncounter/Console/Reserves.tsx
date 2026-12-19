import { useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { Button } from "src/components/Button/Button.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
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
  function slots(reserve: boolean) {
    return rosterSlots(members.filter(m => !!m.inReserve === reserve), board.roster.groups)
      .map(slot => <Placement key={[reserve, slot.group?.id, ...slot.members.map(m => m.instanceId)].join("/")}
        slot={slot} reserve={reserve} canInsert={canInsert} move={move} />);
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

function Placement({ slot: { group, members }, reserve, canInsert, move }: {
  slot: ReturnType<typeof rosterSlots>[number];
  reserve: boolean;
  canInsert: boolean;
  move: (command: RosterRequest) => void;
}) {
  const [excluded, setExcluded] = useState<number[]>([]);
  const [hidden, setHidden] = useState(members.some(m => m.hidden));
  const memberIds = members.map(m => m.instanceId).filter(id => !excluded.includes(id));
  const first = members[0];
  const deploy = (timing: "normal" | "actNext") => move({ type: "deploy", memberIds, hidden, timing });
  return <fieldset className={styles.card}>
    <legend>{group?.name ?? memberLabel(first, true)} · Initiative {first.initiativeEntered ? first.initiative : "missing"}</legend>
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
    <div className={styles.row}>
      {reserve ? <>
        <label><input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} />Deploy hidden</label>
        <Button size="sm" disabled={!memberIds.length} onClick={() => deploy("normal")}>Deploy {memberIds.length}</Button>
        {canInsert && <Button size="sm" disabled={!memberIds.length} onClick={() => deploy("actNext")}>Act next</Button>}
      </> : <Button size="sm" disabled={!memberIds.length}
        onClick={() => move({ type: "park", memberIds })}>Return {memberIds.length} to reserve</Button>}
    </div>
  </fieldset>;
}
