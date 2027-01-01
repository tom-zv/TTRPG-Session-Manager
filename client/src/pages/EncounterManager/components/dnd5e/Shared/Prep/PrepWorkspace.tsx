import { handOnFocus } from "src/services/keyboard/handOnFocus.js";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { fullHpOf } from "shared/domain/encounters/dnd5e/entity.js";
import { rosterSlots } from "../GroupRow.js";
import { initiativeOf, isShared } from "../Menus/sharedTurns.js";
import { reserveNames, shownScore, turnLabel } from "../turnText.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { openingTurns } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { FiArrowRight, FiUserPlus } from "react-icons/fi";
import { GiDiceTwentyFacesTwenty } from "react-icons/gi";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { CreatureReader } from "../../LiveEncounter/CreatureReader/CreatureReader.js";
import { EffectBoard, memberLabel } from "../Effects/useEffectPicker.js";
import { Reserves } from "../../LiveEncounter/Console/Reserves.js";
import { EncounterNotes } from "../../LiveEncounter/Console/EncounterNotes.js";
import { Schedule, type ScheduleSend } from "../../LiveEncounter/Console/Schedule.js";
import { ScheduleMark } from "../../LiveEncounter/Console/DraftMarks.js";
import { PrepOverview } from "./PrepOverview.js";
import { PrepEstimate } from "./PrepEstimate.js";
import { Budget } from "./Budget.js";
import { PrepRoster } from "./PrepRoster.js";
import { PrepPanel } from "./PrepPanel.js";
import { PrepTray } from "./PrepTray.js";
import { useEncounterNotes } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { EntityHpStats } from "../DnD5eEntityRow/EntityHpStats.js";
import { RoundOrder } from "./RoundOrder.js";
import { StartingHp } from "./StartingHp.js";
import { StartPanel } from "./StartPanel.js";
import { RemoveAddedPcs } from "./RemoveAddedPcs.js";
import { usePrepFacts } from "./prepFacts.js";
import { NotesIcon, ScheduleIcon } from "../toolIcons.js";
import { usePartyAdditions } from "./usePartyAdditions.js";
import { useCarriedHp } from "./useCarriedHp.js";
import { useInitiativeEntry } from "./useInitiativeEntry.js";
import { useStartFlow } from "./useStartFlow.js";
import styles from "./PrepWorkspace.module.css";
import { useBoardHeld } from "../BoardHold.js";

type PrepTool = "Reserves" | "Schedule" | "Notes";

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
  /** True when this page sends Start, false once that Start was refused or got no answer. */
  onStart?: (sent: boolean) => void;
  addCombatants: () => void;
  /** Whether this GM can add now. Search stays open while the party arrives. */
  canAdd?: boolean;
  librarySlot?: (node: HTMLSpanElement | null) => void;
  /** Notices about the roster, shown under its heading. */
  banner?: ReactNode;
  /** One change to the private reminders, as in the fight. */
  changeSchedule: ScheduleSend;
  /** Counts the requests to open Reserves, as finding a combatant there asks for. */
  showReserves?: number;
}

/**
 * The GM's setup board: opening combatants by side, an overview beside them, and one switch to
 * collecting initiative. Setup shows no combat controls or pins. Nothing in it changes the players'
 * board; only a successful Start does that.
 */
export function PrepWorkspace(props: Props) {
  const { name, actions, userId, campaignId, editable, addingParty, additions, playersSee, unanswered, onStart } = props;
  const encounter = useCarriedHp(props.encounter, campaignId);
  const [view, setView] = useState<"prep" | "initiative">("prep");
  const [inspectedId, setInspectedId] = useState<number>();
  const [hpId, setHpId] = useState<number>();
  const [budget, setBudget] = useState(false);
  // Where focus goes when the overview comes back: the control that opened the panel.
  const opener = useRef<HTMLElement | "details" | "open">(null);
  const [returned, setReturned] = useState(0);
  const side = useRef<HTMLElement>(null);
  const [bar, setBar] = useState<PrepTool>();
  const barOpener = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(props.showReserves);
  if (shown !== props.showReserves) {
    setShown(props.showReserves);
    if (props.showReserves !== undefined) setBar("Reserves");
  }
  const notes = useEncounterNotes(userId, campaignId, encounter.id);
  const unsavedNotes = !!notes.draft && notes.draft.text !== notes.saved.data?.text;
  const main = useRef<HTMLDivElement>(null);
  const effects = useContext(EffectBoard);
  const prep = usePrepFacts(campaignId, userId);
  const entry = useInitiativeEntry({ encounter, actions, facts: prep.facts, unanswered });
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const turns = openingTurns(board);
  const blanks = turns.filter(turn => !turn.entered).map(turn => turnLabel(board.roster.groups, encounter.entities, turn.slot.id, turn.slot.memberIds));
  const names = useMemo(() => new Map(encounter.entities.map(member => [member.instanceId, memberLabel(member, true)])), [encounter.entities]);
  // Who Starting HP covers: a PC arriving, leaving or moving sides or placement changes it, and so does an effect on its maximum.
  const partyKey = encounter.entities.filter(member => member.role === "pc").map(member =>
    `${member.instanceId}:${member.templateId}:${member.affiliation ?? ""}:${member.inGrave ? "g" : ""}${member.inReserve ? "r" : ""}:${fullHpOf(member) - member.maxHp}`).join("|");
  const flow = useStartFlow({
    campaignId, encounterId: encounter.id, actions, unanswered, onStart, names, partyKey, hasBlanks: blanks.length > 0,
    scores: turns.map(turn => `${turn.slot.id}:${turn.entered ? turn.slot.initiative : "-"}`).join("|"),
  });
  const inspected = encounter.entities.find(member => member.instanceId === inspectedId);
  useEffect(() => { if (inspectedId !== undefined && !inspected) setInspectedId(undefined); }, [inspected, inspectedId]);
  const hpMember = encounter.entities.find(member => member.instanceId === hpId);
  const open = (panel: { inspect?: number; hp?: number; budget?: boolean }) => {
    opener.current = panel.budget ? "details" : document.activeElement as HTMLElement | null;
    setInspectedId(panel.inspect);
    setHpId(panel.hp);
    setBudget(!!panel.budget);
  };
  const close = () => {
    setInspectedId(undefined);
    setHpId(undefined);
    setBudget(false);
    setReturned(count => count + 1);
  };
  // Leaving initiative brings the overview back with focus on the button that left it.
  const leaveInitiative = () => {
    opener.current = "open";
    setView("prep");
    setReturned(count => count + 1);
  };
  const openTray = (tool: PrepTool) => {
    barOpener.current = document.activeElement as HTMLElement | null;
    setBar(tool);
  };
  const closeTray = () => {
    setBar(undefined);
    if (barOpener.current?.isConnected) barOpener.current.focus();
  };
  const inspect = (id: number) => open({ inspect: id });
  const editHp = (id: number) => open({ hp: id });
  const panelOpen = inspectedId !== undefined || hpId !== undefined || budget;
  useEffect(() => {
    if (!returned) return;
    const target = typeof opener.current === "string"
      ? side.current?.querySelector<HTMLElement>(`[data-${opener.current}]`) : opener.current;
    if (target?.isConnected) target.focus();
  }, [returned]);
  // A committed field or a removed row leaves focus on the page, where Escape still has to work.
  useEffect(() => {
    if (!panelOpen && !bar) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== document.body || event.defaultPrevented) return;
      if (bar) closeTray();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen, bar]);
  useHistoryButtons("view", direction => {
    // Another section is shown over this board, or its panels stay as they are on the way forward.
    if (direction === "forward" || main.current?.closest("[inert]")) return false;
    if (bar) closeTray();
    else close();
    return true;
  }, panelOpen || !!bar);
  const canRoll = board.entityStates.some(member => {
    if (member.inGrave || (member.initiativeEntered &&
      !board.roster.extraTurns?.some(turn => turn.instanceId === member.instanceId && !turn.initiativeEntered))) return false;
    const group = board.roster.groups.find(item => item.memberIds.includes(member.instanceId));
    return !(group?.memberIds ?? [member.instanceId]).some(id => encounter.entities.find(other => other.instanceId === id)?.role === "pc");
  });
  const held = useBoardHeld();
  const disabled = !editable || addingParty;
  // Scores and starting HP stand still while Start reads them and waits for the board.
  const frozen = disabled || flow.locked;
  const unsaved = entry.unsaved;
  const reserves = encounter.entities.filter(member => !member.inGrave && member.inReserve).length;
  const showInitiative = view === "initiative";
  // A reserve takes a roll with the others and holds nothing up. Both scores of one combatant stay together.
  const reserveName = reserveNames(board, encounter.entities);
  const waiting = rosterSlots(encounter.entities.filter(member => !member.inGrave && member.inReserve), board.roster.groups).map(({ group, members }) => {
    const [first] = members;
    const shared = isShared({ group });
    const second = board.roster.extraTurns?.find(turn => turn.instanceId === first.instanceId);
    const turns = [first, ...(second ? [second] : [])];
    const scores = turns.filter(turn => turn.initiativeEntered !== false).map(turn => shownScore(turn.initiative));
    // Roll missing skips a turn a PC shares, and needs the Dexterity of whoever rolls.
    const roller = encounter.entities.find(member => member.instanceId === (group?.rollerId ?? first.instanceId));
    const rolls = !!prep.facts && !!roller && initiativeOf(roller, prep.facts) !== undefined &&
      !encounter.entities.some(member => member.role === "pc" && (group?.memberIds ?? [first.instanceId]).includes(member.instanceId));
    const text = [
      scores.length > 0 && `${shared ? "Shared turn" : scores.length > 1 ? "Turns" : "Turn"} at ${scores.join(" and ")}`,
      scores.length < turns.length && (rolls ? "Included in NPC rolls" : "No score yet") + (scores.length ? " for the other turn" : ""),
    ].filter(Boolean).join(" · ");
    return { id: first.instanceId, name: `${reserveName.get(group ? `group:${group.id}` : `actor:${first.instanceId}`)}${shared ? ` × ${members.length}` : ""}`, text };
  });
  /** What a temporary panel returns to. */
  const underneath = showInitiative ? "At the table" : "Overview";

  const roster = <PrepRoster {...{ encounter, actions, inspect, editHp, playersSee }} inspectedId={inspectedId ?? hpId} facts={prep.facts}
    entry={showInitiative ? entry : undefined} disabled={showInitiative ? frozen : disabled}
    add={props.addCombatants} canAdd={props.canAdd ?? true} librarySlot={props.librarySlot} banner={props.banner} openReserves={() => openTray("Reserves")} />;
  const populated = encounter.entities.some(member => !member.inGrave);

  return <div className={styles.workspace} data-blank={!populated || undefined} onKeyDown={event => {
    // Escape in a text field, a dialog or a menu belongs to that control.
    if (event.key === "Escape" && panelOpen && !event.defaultPrevented &&
      !(event.target as Element).closest('textarea, select, input:not([type="checkbox"]), [role="dialog"], [role="menu"]')) close();
  }}>
    <div ref={main} className={styles.main}>
      {roster}
    </div>
    {populated && <aside ref={side} className={styles.side} aria-label="Overview and inspector">
      {hpMember ? <PrepPanel title="Starting HP" back={{ label: underneath, go: close }}>
        <div className={styles.hpEditor} inert={disabled}>
          <h3>{memberLabel(hpMember, true)}</h3>
          <EntityHpStats entity={hpMember} mode="edit" canMutate onMaxHpChange={hp => actions.hp.setHp(hpMember.instanceId, hp)}
            onCurrentHpChange={hp => actions.hp.setCurrentHp(hpMember.instanceId, hp)}
            // A player character's temporary HP stays on its sheet.
            onPrepTempHpChange={hpMember.role === "pc" ? undefined : tempHp => actions.hp.setPrepTempHp(hpMember.instanceId, tempHp)} />
          <p>Double-click current or maximum HP, or press Enter on it, to change it.
            {hpMember.role === "pc" && " Temporary HP stays on the character sheet."}</p>
        </div>
      </PrepPanel> : inspected ? <PrepPanel key={inspected.instanceId} title="Inspect" back={{ label: underneath, go: close }}
        bodyLabel="Combatant reader">
        {/* The live board's reader, told which combatant setup is looking at. */}
        <EffectBoard value={effects && { ...effects, selected: inspected }}>
          <CreatureReader entity={{ ...inspected, affiliation: inspected.affiliation ?? (inspected.role === "pc" ? "party" : "enemy") }} />
        </EffectBoard>
      </PrepPanel> : budget ? <PrepPanel title="XP budget" back={{ label: underneath, go: close }} flush>
        <Budget encounter={encounter} userId={userId} />
      </PrepPanel> : showInitiative ? <PrepPanel title="At the table" back={{ label: "Overview", go: leaveInitiative }} flush
        foot={<StartPanel flow={flow} playersSee={playersSee} thisName={name} encounterId={encounter.id} blanks={blanks}
          openingTurns={turns.length} busy={frozen || entry.busy} unsaved={unsaved} editScores={() => [...main.current?.querySelectorAll<HTMLInputElement>("input[data-score-input]") ?? []]
            .find(field => field.value.trim() === "" && !field.disabled)?.focus()} />}>
        <div className={styles.table}>
          <div className={styles.tableHead}>
            <h3>Round 1 order</h3>
            <small>{turns.length} {turns.length === 1 ? "turn" : "turns"}</small>
            {entry.busy && <small role="status">Saving…</small>}
            <button type="button" className={styles.roll} disabled={frozen || held || !canRoll || entry.busy || unsaved.size > 0} onClick={() => void entry.rollMissing()}
              title="Rolls each blank NPC turn once, including reserves. PC turns are never rolled."><GiDiceTwentyFacesTwenty aria-hidden="true" /> Roll missing NPCs</button>
          </div>
          {entry.failure && <p role="alert">{entry.failure === "unanswered" ? NO_ANSWER_NOTICE
            : "Change refused. Check the board and enter it again."}</p>}
          <RoundOrder encounter={encounter} facts={prep.facts} entry={entry} disabled={frozen} />
          {waiting.length > 0 && <div className={styles.waiting}>
            {waiting.map(({ id, name: who, text }) => <p key={id}><strong>Reserve · {who}</strong> · {text}</p>)}
          </div>}
          <StartingHp encounter={encounter} hp={flow.hp} disabled={frozen} />
        </div>
      </PrepPanel> : <PrepOverview encounter={encounter} userId={userId} campaignId={campaignId}
        foot={<div className={styles.handoff}>
          <div>
            <strong>{turns.length ? "At the table" : "No opening turns"}</strong>
            <p>{!turns.length ? "Add a combatant to the opening roster to begin."
              : playersSee?.id === encounter.id ? "Players already see this encounter."
                : playersSee ? `Players stay on ${playersSee.name} until round 1.` : "Players wait until round 1."}</p>
          </div>
          <button type="button" className={styles.control} data-open disabled={!turns.length && !encounter.entities.length}
            title="Collect scores. Opening it changes nothing for the players." onClick={event => {
              // After a touch the field would bring up the keyboard over the roster.
              if ((event.nativeEvent as PointerEvent).pointerType !== "touch") handOnFocus(event.currentTarget, () => document.querySelector<HTMLElement>('input[aria-label^="Initiative for"]:enabled'));
              setView("initiative");
            }}>
            Open initiative <FiArrowRight aria-hidden="true" />
          </button>
        </div>}
        openNotes={() => openTray("Notes")}
        estimate={<PrepEstimate encounter={encounter} templates={prep.templates} error={prep.error}
          fetching={prep.fetching} retry={prep.retry} showDetails={() => open({ budget: true })} />}
        removal={<RemoveAddedPcs review={additions.review} attribution={additions.attribution} actions={actions} disabled={disabled} />} />}
    </aside>}
    <div className={styles.foot} role="toolbar" aria-label="Preparation tools">
      {([["Reserves", FiUserPlus], ["Schedule", ScheduleIcon], ["Notes", NotesIcon]] as const).map(([tool, Icon]) => <button key={tool} type="button"
        className={styles.tool} data-tool={tool} aria-expanded={bar === tool}
        onClick={() => bar === tool ? closeTray() : openTray(tool)}>
        <Icon aria-hidden="true" /> {tool}{" "}
        {tool === "Reserves" ? <span className={styles.count}>{reserves}</span>
          : tool === "Schedule" ? <ScheduleMark userId={userId} encounterId={encounter.id} /> : unsavedNotes && <span title="Unsaved draft">•</span>}
      </button>)}
    </div>
    {bar && <PrepTray key={bar} title={bar === "Notes" ? "GM notes" : bar === "Schedule" ? "Encounter schedule" : bar} close={closeTray}
      bare={bar !== "Notes"} narrow={bar === "Schedule"}>
      {bar === "Reserves" ? <Reserves encounter={encounter} facts={prep.facts} disabled={frozen}
        apply={(version, command) => actions.roster.apply(version, command)} />
        : bar === "Schedule" ? <Schedule encounter={encounter} userId={userId} disabled={disabled || held} send={props.changeSchedule} />
        : <div className={styles.notesEditor}><EncounterNotes userId={userId} campaignId={campaignId} encounterId={encounter.id} /></div>}
    </PrepTray>}
  </div>;
}
