import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { FiClock } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import {
  firstOpenRound, lastRoundOf, nextReminderRound, playOrder, SCHEDULE_LIMITS, scheduleClock, scheduleOf,
  type EncounterSchedule, type ReminderPlan, type ScheduleCommand, type ScheduledReminder,
} from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { reserveEntries } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { reserveNames } from "../../Shared/turnText.js";
import { ReminderPanel, ReminderRow } from "./ReminderParts.js";
import { linkStatus, neighbours, timeText } from "./scheduleText.js";
import { useScheduleDraft, type ScheduleDraft } from "./useScheduleDraft.js";
import styles from "./Schedule.module.css";

/** `unanswered` once the board has been read again and still may not show it. */
export type ScheduleSend = (command: ScheduleCommand) => Promise<"accepted" | "refused" | "unanswered">;

interface Props {
  encounter: DnD5eEncounter;
  userId: number;
  send: ScheduleSend;
  disabled?: boolean;
}

const samePlan = (a: ReminderPlan, b: ReminderPlan) => a.text === b.text && a.round === b.round && a.repeat === b.repeat &&
  a.count === b.count && a.side === b.side && a.link?.entry === b.link?.entry;

/** Whether the board shows exactly what was sent. */
function applied({ reminders, nextId }: EncounterSchedule, command: ScheduleCommand) {
  if (command.type === "done") return false;
  const found = reminders.find(reminder => reminder.id === command.id);
  if (command.type === "stop") return !found && command.id < nextId;
  return !!found && found.revision === (command.type === "create" ? 1 : command.revision + 1) && samePlan(found, command.plan);
}

const outcome = (command: ScheduleCommand) => command.type === "stop" ? "Reminder stopped" : "Reminder saved";

/** The GM's private reminders: what is still to come, and one being written. */
export function Schedule({ encounter, userId, send, disabled = false }: Props) {
  const close = useContext(ToolClose);
  const { draft, edit, latest } = useScheduleDraft(userId, encounter.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"refused" | "unanswered">();
  const [told, setTold] = useState<string>();
  const board = useMemo(() => rosterState({ ...encounter, entityStates: encounter.entities }), [encounter]);
  const schedule = scheduleOf(board);
  const root = useRef<HTMLDivElement>(null);
  const place = draft ? draft.stopping ? "stop" : "edit" : "list";
  const [seen, setSeen] = useState<string>();
  useEffect(() => {
    if (seen === place) return;
    setSeen(place);
    root.current?.querySelector<HTMLElement>(`[data-focus="${place}"]`)?.focus({ preventScroll: true });
  }, [place, seen]);

  const finish = (command: ScheduleCommand) => {
    edit(null);
    setProblem(undefined);
    setTold(outcome(command));
  };
  // The answer was lost, or the popup was closed before it came. The board has it all the same.
  const landed = !busy && draft?.sent && applied(schedule, draft.sent) ? draft.sent : undefined;
  useEffect(() => { if (landed) finish(landed); });

  async function submit(command: ScheduleCommand) {
    if (!draft || busy) return;
    const out = { ...draft, sent: command };
    edit(out);
    setBusy(true);
    setProblem(undefined);
    const result = await send(command);
    setBusy(false);
    if (result === "accepted") {
      if (latest() === out) finish(command);
      return;
    }
    if (result === "refused" && latest() === out) edit({ ...out, sent: undefined });
    setProblem(result);
  }
  const change = (next: Partial<ScheduleDraft>) => {
    if (!draft) return;
    edit({ ...draft, ...next, sent: undefined });
    setProblem(undefined);
  };
  const open = (next: ScheduleDraft) => {
    setTold(undefined);
    setProblem(undefined);
    edit(next);
  };

  return <div ref={root}>
    {!draft ? <List board={board} schedule={schedule} told={told} disabled={disabled} close={close}
      create={() => open({ text: "", round: String(board.currentRound + 1), repeat: false, atCount: false, count: "20", side: "start" })}
      open={(reminder, round) => open({ id: reminder.id, revision: reminder.revision, text: reminder.text, round: String(round), repeat: reminder.repeat,
        atCount: reminder.count !== null, count: String(reminder.count ?? 20), side: reminder.side, link: reminder.link })} />
      : draft.stopping ? <ReminderPanel title="Stop this reminder?" foot={<>
        <button type="button" data-focus="stop" className={`${styles.link} ${styles.spacer}`} disabled={busy} onClick={() => change({ stopping: undefined })}>Keep editing</button>
        <button type="button" className={`${styles.secondary} ${styles.danger}`} disabled={disabled || busy || !schedule.reminders.some(({ id }) => id === draft.id)}
          onClick={() => {
            const current = schedule.reminders.find(({ id }) => id === draft.id);
            if (current) void submit({ type: "stop", id: current.id, revision: current.revision });
          }}>Stop reminder</button>
      </>}>
        <div className={styles.event}><div className={styles.copy}>
          <p>{schedule.reminders.find(({ id }) => id === draft.id)?.text ?? draft.text}</p>
          <div className={styles.dest}>Remove future reminders. Items already in Pending stay there.</div>
          <Problem problem={problem} />
        </div></div>
      </ReminderPanel>
        : <Editor {...{ encounter, board, schedule, draft, change, busy, disabled, problem }} save={command => void submit(command)}
          cancel={() => { edit(null); setProblem(undefined); }} />}
  </div>;
}

function Problem({ problem }: { problem?: "refused" | "unanswered" }) {
  return problem && <p role="alert" className={styles.warn}>
    {problem === "unanswered" ? NO_ANSWER_NOTICE : "Not saved. The schedule or the turn changed. Check it and try again."}</p>;
}

function List({ board, schedule, told, disabled, close, create, open }: {
  board: RosterState; schedule: EncounterSchedule; told?: string; disabled: boolean; close?: () => void;
  create: () => void; open: (reminder: ScheduledReminder, round: number) => void;
}) {
  const clock = scheduleClock(board);
  const rows = schedule.reminders.flatMap(reminder => {
    const last = lastRoundOf(schedule, reminder.id);
    const round = nextReminderRound(reminder, clock, last);
    // One that came up is done here. One that was passed without coming up is still shown, so it is not lost unseen.
    return round !== null ? [{ reminder, round, passed: false }] : last === 0 ? [{ reminder, round: reminder.round, passed: true }] : [];
  }).sort((a, b) => a.round - b.round || playOrder(a.reminder, b.reminder) || a.reminder.id - b.reminder.id);
  return <ReminderPanel title="Encounter schedule" rows="plan" foot={<>
    <button type="button" data-focus="list" className={styles.link} onClick={close}>Close</button>
    <small role="status" className={styles.told}>{told}</small>
    <button type="button" className={styles.primary} disabled={disabled} onClick={create}>+ New reminder</button>
  </>}>
    {!rows.length && <p className={styles.empty}>Nothing scheduled.</p>}
    {rows.map(({ reminder, round, passed }) => <ReminderRow key={reminder.id} item={{ ...reminder, round }} board={board}
      note={passed && <span className={styles.warn}>Passed without coming up. Edit it to choose a later round.</span>}>
      <button type="button" className={styles.secondary} disabled={disabled} aria-label={`Edit ${reminder.text}`}
        onClick={() => open(reminder, round)}>Edit</button>
    </ReminderRow>)}
  </ReminderPanel>;
}

function Editor({ encounter, board, schedule, draft, change, busy, disabled, problem, save, cancel }: {
  encounter: DnD5eEncounter; board: RosterState; schedule: EncounterSchedule; draft: ScheduleDraft; busy: boolean; disabled: boolean;
  problem?: "refused" | "unanswered";
  change: (next: Partial<ScheduleDraft>) => void; save: (command: ScheduleCommand) => void; cancel: () => void;
}) {
  const current = schedule.reminders.find(({ id }) => id === draft.id);
  const round = Number(draft.round), count = draft.atCount ? Number(draft.count) : null;
  const text = draft.text.trim();
  const timing = { round, repeat: draft.repeat, count, side: draft.side };
  const invalid = !text ? "Enter reminder text."
    : !draft.round.trim() || !Number.isInteger(round) || round < 1 || round > SCHEDULE_LIMITS.round ? "Choose a round of 1 or higher."
      : count !== null && (!draft.count.trim() || !Number.isFinite(count) || Math.abs(count) > SCHEDULE_LIMITS.count) ? "Enter an initiative count." : undefined;
  const first = invalid ? null : firstOpenRound(timing, scheduleClock(board), current ? lastRoundOf(schedule, current.id) : 0);
  const missed = first !== null && round < first;
  const where = invalid || missed ? undefined : neighbours(board, encounter.entities, timing);
  const plan: ReminderPlan = { ...timing, text, ...(draft.link && { link: draft.link }) };
  const names = reserveNames(board, encounter.entities);
  const entries = reserveEntries(board);
  const { link } = draft;
  const roundField = useRef<HTMLInputElement>(null);
  return <ReminderPanel title={draft.id === undefined ? "New reminder" : "Edit reminder"} wide foot={<>
    {current ? <button type="button" className={`${styles.danger} ${styles.spacer}`} disabled={disabled || busy}
      onClick={() => change({ stopping: true })}>Stop reminder…</button> : <span className={styles.spacer} />}
    <button type="button" className={styles.secondary} disabled={busy} onClick={cancel}>Cancel</button>
    <button type="button" className={styles.primary} disabled={disabled || busy || !!invalid || missed}
      onClick={() => save(current ? { type: "edit", id: current.id, revision: current.revision, plan } : { type: "create", id: schedule.nextId, plan })}>
      {busy ? "Saving…" : "Save reminder"}</button>
  </>}>
    <fieldset className={styles.editor} disabled={busy}>
      <label>Reminder<input type="text" data-focus="edit" autoComplete="off" maxLength={SCHEDULE_LIMITS.text} placeholder="What should you remember?"
        value={draft.text} onChange={event => change({ text: event.target.value })} /></label>
      <div className={styles.fields} data-count={draft.atCount || undefined}>
        <label>{draft.repeat ? "From" : "Round"}<input ref={roundField} type="number" min={1} inputMode="numeric" value={draft.round}
          onChange={event => change({ round: event.target.value })} /></label>
        <label>Repeat<select value={draft.repeat ? "repeat" : "once"} onChange={event => change({ repeat: event.target.value === "repeat" })}>
          <option value="once">Once</option><option value="repeat">Every round</option></select></label>
        <label>When<select value={draft.atCount ? "count" : "round"} onChange={event => change({ atCount: event.target.value === "count" })}>
          <option value="round">Round</option><option value="count">Initiative</option></select></label>
        {draft.atCount && <label>Count<input type="number" step="any" value={draft.count} onChange={event => change({ count: event.target.value })} /></label>}
        <div className={styles.field}><span>Position</span><div className={styles.edgeChoice} role="group" aria-label="Position">
          {(["start", "end"] as const).map(side => <button key={side} type="button" aria-pressed={draft.side === side}
            title={side === "start" ? "Start of round or before tied turns" : "End of round or after tied turns"}
            onClick={() => change({ side })}>{side === "start" ? "Start" : "End"}</button>)}
        </div></div>
      </div>
      <div className={styles.linked}><label>Linked reserve · Optional
        <select value={link?.entry ?? ""} onChange={event => {
          const entry = entries.find(({ id }) => id === event.target.value);
          change({ link: entry && { entry: entry.id, name: names.get(entry.id) ?? entry.id, memberIds: entry.members.map(row => row.instanceId) } });
        }}>
          <option value="">None</option>
          {link && <option value={link.entry}>{link.name} · {linkStatus(board, link).text}</option>}
          {entries.filter(({ id }) => id !== link?.entry).map(({ id, members }) =>
            <option key={id} value={id}>{names.get(id)} · {members.length} waiting</option>)}
        </select></label></div>
      {draft.id !== undefined && !busy && (!current ? <p role="alert" className={styles.warn}>This reminder was stopped. Saving makes a new one.</p>
        : current.revision !== draft.revision && <p role="alert" className={styles.warn}>
          This reminder changed since you opened it: {timeText(current.round, current)} · {current.text} Saving replaces it.</p>)}
      <Problem problem={problem} />
      <div className={invalid || missed ? `${styles.first} ${styles.warn}` : styles.first} role="status">
        <FiClock aria-hidden="true" />
        <span>{invalid ?? (missed ? "That time has passed." : [`${draft.repeat ? "From round" : "Round"} ${round}`,
          where ?? (board.phase === "setup" ? "The order is set at Start" : undefined)].filter(Boolean).join(" · "))}</span>
        {missed && <button type="button" className={styles.link} onClick={() => {
          change({ round: String(first) });
          roundField.current?.focus();
        }}>Use round {first}</button>}
      </div>
    </fieldset>
  </ReminderPanel>;
}
