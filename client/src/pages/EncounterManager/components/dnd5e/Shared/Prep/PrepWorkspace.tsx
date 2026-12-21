import { useEffect, useMemo, useRef, useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { openingTurns } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { Button } from "src/components/Button/Button.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { DnD5eEntityCard } from "../DnD5eEntityCard/DnD5eEntityCard.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { Reserves } from "../../LiveEncounter/Console/Reserves.js";
import { EncounterNotes } from "../../LiveEncounter/Console/EncounterNotes.js";
import { PrepOverview } from "./PrepOverview.js";
import { PrepEstimate } from "./PrepEstimate.js";
import { PrepRoster } from "./PrepRoster.js";
import { RoundOrder } from "./RoundOrder.js";
import { StartingHp } from "./StartingHp.js";
import { StartPanel } from "./StartPanel.js";
import { RemoveAddedPcs } from "./RemoveAddedPcs.js";
import { usePrepFacts } from "./prepFacts.js";
import { usePartyAdditions } from "./usePartyAdditions.js";
import { useInitiativeEntry } from "./useInitiativeEntry.js";
import { useStartFlow } from "./useStartFlow.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  name: string;
  actions: DnD5eEncounterActions;
  userId: number;
  campaignId: number;
  /** The GM may edit now: not read-only, not busy joining and not mid party addition. */
  editable: boolean;
  addingParty: boolean;
  additions: ReturnType<typeof usePartyAdditions>;
  playersSee: { id: number; name: string } | null;
  unanswered: () => boolean;
  addCombatants: () => void;
  onRenamed: (name: string) => void;
}

/**
 * The GM's setup board: opening combatants by side, an overview beside them, and one switch to
 * collecting initiative. Setup shows no combat controls or pins. Nothing in it changes the players'
 * board; only a successful Start does that.
 */
export function PrepWorkspace(props: Props) {
  const { encounter, name, actions, userId, campaignId, editable, addingParty, additions, playersSee, unanswered } = props;
  const [view, setView] = useState<"prep" | "initiative">("prep");
  const [inspectedId, setInspectedId] = useState<number>();
  const [bar, setBar] = useState<"Reserves" | "GM notes">();
  const main = useRef<HTMLDivElement>(null);
  const prep = usePrepFacts(campaignId, userId);
  const entry = useInitiativeEntry({ encounter, actions, facts: prep.facts, unanswered });
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const turns = openingTurns(board);
  const label = (ids: number[], slotId: string) => board.roster.groups.find(group => `group:${group.id}` === slotId)?.name
    ?? memberLabel(encounter.entities.find(member => member.instanceId === ids[0])!, true);
  const blanks = turns.filter(turn => !turn.entered).map(turn => label(turn.slot.memberIds, turn.slot.id));
  const names = useMemo(() => new Map(encounter.entities.map(member => [member.instanceId, memberLabel(member, true)])), [encounter.entities]);
  // Who Starting HP covers: a PC arriving, leaving or moving sides or placement changes it.
  const partyKey = encounter.entities.filter(member => member.role === "pc").map(member =>
    `${member.instanceId}:${member.templateId}:${member.affiliation ?? ""}:${member.inGrave ? "g" : ""}${member.inReserve ? "r" : ""}`).join("|");
  const flow = useStartFlow({
    campaignId, encounterId: encounter.id, actions, unanswered, names, partyKey, hasBlanks: blanks.length > 0,
    scores: turns.map(turn => `${turn.slot.id}:${turn.entered ? turn.slot.initiative : "-"}`).join("|"),
  });
  const inspected = encounter.entities.find(member => member.instanceId === inspectedId);
  useEffect(() => { if (inspectedId !== undefined && !inspected) setInspectedId(undefined); }, [inspected, inspectedId]);
  const canRoll = board.entityStates.some(member => {
    if (member.inGrave || member.initiativeEntered) return false;
    const group = board.roster.groups.find(item => item.memberIds.includes(member.instanceId));
    return !(group?.memberIds ?? [member.instanceId]).some(id => encounter.entities.find(other => other.instanceId === id)?.role === "pc");
  });
  const disabled = !editable || addingParty;
  // Scores and starting HP stand still while Start reads them and waits for the board.
  const frozen = disabled || flow.locked;
  const unsaved = entry.unsaved;
  const reserves = encounter.entities.filter(member => !member.inGrave && member.inReserve).length;
  const showInitiative = view === "initiative";

  return <div className={styles.workspace} onKeyDown={event => {
    if (event.key === "Escape" && inspectedId !== undefined && !event.defaultPrevented &&
      !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) setInspectedId(undefined);
  }}>
    <div ref={main} className={styles.main}>
      <div className={styles.toolbar}>
        <h2>{showInitiative ? "Initiative" : "Preparation"}</h2>
        {showInitiative
          ? <Button size="sm" onClick={() => setView("prep")}>← Back to preparation</Button>
          : <Button size="sm" disabled={!turns.length && !encounter.entities.length} onClick={() => setView("initiative")}
            title="Collect scores. Opening it changes nothing for the players.">Open initiative</Button>}
        {showInitiative && <>
          <Button size="sm" disabled={frozen || !canRoll || entry.busy || unsaved.size > 0} onClick={() => void entry.rollMissing()}
            title="Rolls each blank NPC turn once. PC turns are never rolled.">Roll missing NPCs</Button>
          {entry.busy && <small role="status">Saving…</small>}
        </>}
      </div>
      {entry.failure && <p role="alert">{entry.failure === "unanswered" ? NO_ANSWER_NOTICE
        : "Change refused. Check the board and enter it again."}</p>}
      {showInitiative ? <div className={styles.initiative}>
        <PrepRoster {...{ encounter, actions }} facts={prep.facts} inspectedId={inspectedId} inspect={setInspectedId} entry={entry} disabled={frozen} />
        <RoundOrder encounter={encounter} facts={prep.facts} entry={entry} disabled={frozen} />
      </div> : <PrepRoster {...{ encounter, actions }} facts={prep.facts} inspectedId={inspectedId} inspect={setInspectedId} disabled={disabled} />}
      {showInitiative && <>
        <StartingHp encounter={encounter} hp={flow.hp} disabled={frozen} />
        <StartPanel flow={flow} playersSee={playersSee} thisName={name} encounterId={encounter.id} blanks={blanks}
          openingTurns={turns.length} busy={frozen || entry.busy} unsaved={unsaved} editScores={() => [...main.current?.querySelectorAll<HTMLInputElement>("input[data-score-input]") ?? []]
            .find(field => field.value.trim() === "" && !field.disabled)?.focus()} />
      </>}
      <div className={styles.bar} role="toolbar" aria-label="Preparation tools">
        {(["Reserves", "GM notes"] as const).map(tab => <Button key={tab} size="sm" aria-pressed={bar === tab}
          onClick={() => setBar(bar === tab ? undefined : tab)}>{tab === "Reserves" ? `Reserves · ${reserves}` : tab}</Button>)}
      </div>
      {bar === "Reserves" && <Reserves encounter={encounter} unanswered={unanswered}
        apply={(version, command) => actions.roster.apply(version, command)} />}
      {bar === "GM notes" && <EncounterNotes userId={userId} campaignId={campaignId} encounterId={encounter.id} />}
    </div>
    <aside className={styles.side} aria-label="Overview and inspector">
      {inspected ? <>
        <Button size="sm" onClick={() => setInspectedId(undefined)}>← Overview</Button>
        <DnD5eEntityCard entity={{ ...inspected, name: memberLabel(inspected, true) }} />
      </> : <PrepOverview encounter={encounter} name={name} userId={userId} campaignId={campaignId} disabled={disabled}
        onRenamed={props.onRenamed} addCombatants={props.addCombatants}
        estimate={<PrepEstimate encounter={encounter} userId={userId} templates={prep.templates} error={prep.error}
          fetching={prep.fetching} retry={prep.retry} />}
        removal={<RemoveAddedPcs review={additions.review} attribution={additions.attribution} actions={actions} disabled={disabled} />} />}
    </aside>
  </div>;
}
