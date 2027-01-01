import type { DnD5eEncounterState } from "../encounter.js";
import type { RosterState, SlotId, TurnSlot } from "./rosterTypes.js";
import { rankOfCount, replayTurn, slotRank } from "./turnSlots.js";

export const SCHEDULE_LIMITS = { reminders: 200, text: 300, round: 9999, count: 999 } as const;

/** Where a reminder falls. A count is an initiative total, null the round itself. */
export interface ReminderTiming {
  /** The first round it falls in. */
  round: number;
  /** Every round from then on. Otherwise once. */
  repeat: boolean;
  count: number | null;
  side: "start" | "end";
}

/** One reserve entry, by who waited in it. The name is what the GM linked, never a way to find another. */
export interface ReserveLink {
  entry: SlotId;
  name: string;
  memberIds: number[];
}

/** What the GM writes. */
export interface ReminderPlan extends ReminderTiming {
  text: string;
  link?: ReserveLink;
}

export interface ScheduledReminder extends ReminderPlan {
  id: number;
  /** Counts edits, so an answer to older words or timing is refused. */
  revision: number;
}

/** Which reminder comes up in which round, before any turn has passed it. */
export interface PlannedReminder extends Omit<ReminderPlan, "round"> {
  reminderId: number;
  revision: number;
  round: number;
}

/** One time a reminder really came up, as it read then. Later edits leave it alone. */
export interface DueReminder extends PlannedReminder {
  /** `<reminder>:<round>:<turn>`. The turn that passed it is never the same one again, so a fresh advance after
   * an undo asks afresh while a redo brings this one back. */
  id: string;
  /** The GM settled it in the review of that turn. */
  settled?: true;
}

/** Private to the GM: every player view, notice, log and history row leaves it out.
 * What the GM wrote, what came up and what was done about it later are kept apart, so undoing the turn that
 * passed a reminder never collides with a later edit or a later Done. */
export interface EncounterSchedule {
  /** Never reused, also after an undo. */
  nextId: number;
  /** In the order they were made. */
  reminders: ScheduledReminder[];
  /** Everything that came up in this run, in play order. It also says how far each reminder has come. */
  due: DueReminder[];
  /** Occurrences the GM cleared from Pending. One whose turn is undone stays here for a redo. */
  done: string[];
  /** Board versions that changed nothing but this, or that were other private work (`privateWork`). A player's open work must not notice them. */
  edits: number;
}

/** GM requests, replayed as they are. `id` of a new one is the board's next ID, so a repeated send adds nothing. */
export type ScheduleCommand =
  | { type: "create"; id: number; plan: ReminderPlan }
  | { type: "edit"; id: number; revision: number; plan: ReminderPlan }
  /** Nothing more comes up. What is already pending stays. */
  | { type: "stop"; id: number; revision: number }
  /** Clears one that is pending and does nothing else. */
  | { type: "done"; dueId: string };

/** An answer in the turn review, to the reminder as it was shown. Without `done` it goes to Pending. */
export interface ReminderAnswer {
  reminderId: number;
  round: number;
  revision: number;
  done?: true;
}

/** The reminders one accepted turn start passed, in play order. */
export interface RemindersDue {
  due: DueReminder[];
}

export const emptySchedule: EncounterSchedule = { nextId: 1, reminders: [], due: [], done: [], edits: 0 };

export const scheduleOf = (state: Pick<DnD5eEncounterState, "schedule">) => state.schedule ?? emptySchedule;

/** Came up and still waits for the GM, in play order. */
export function pendingReminders(schedule: EncounterSchedule): DueReminder[] {
  const done = new Set(schedule.done);
  return schedule.due.filter(item => !item.settled && !done.has(item.id));
}

/** The last round a reminder came up in. An edit keeps it, so nothing comes up twice in one round. */
export const lastRoundOf = ({ due }: Pick<EncounterSchedule, "due">, reminderId: number) =>
  due.reduce((last, item) => item.reminderId === reminderId ? Math.max(last, item.round) : last, 0);

/** Board changes that a player's open work is unaffected by. */
export const playVersion = (state: Pick<DnD5eEncounterState, "version" | "schedule">) => state.version - (state.schedule?.edits ?? 0);

/** The board a piece of open work was based on. */
export interface BoardSeen {
  version: number;
  /** Its `playVersion`. While this stands, the work holds for a newer version too. */
  play: number;
}

export const boardSeen = (state: Pick<DnD5eEncounterState, "version" | "schedule"> | null | undefined): BoardSeen =>
  state ? { version: state.version, play: playVersion(state) } : { version: 0, play: 0 };

/** How far play has come: the furthest count of the round. Null is the tail of turns without a score. */
export interface ScheduleClock {
  round: number;
  reached: number | null;
}

/** Before Start nothing is reached. Null outside a fight, and on a turn from before occurrences were stored,
 * which does not say how far the round came. */
export function scheduleClock(state: DnD5eEncounterState): ScheduleClock | null {
  if (state.phase === "setup") return { round: 0, reached: null };
  const occurrence = state.phase === "running" ? state.roster?.schedule.occurrence : undefined;
  return occurrence ? { round: state.currentRound, reached: occurrence.reached } : null;
}

type Place = Pick<ReminderTiming, "count" | "side">;

/** The start of a round comes before every count and its end after the last turn, with or without a score. */
const rankOf = ({ count, side }: Place) => count ?? (side === "start" ? Infinity : -Infinity);

export const playOrder = (a: Place, b: Place) => {
  const left = rankOf(a), right = rankOf(b);
  return left === right ? Number(a.side === "end") - Number(b.side === "end") : right > left ? 1 : -1;
};

/** Whether this place in that round is still to come. A turn at a count has passed its start and not its end. */
function isAhead(place: Place, round: number, clock: ScheduleClock) {
  if (round !== clock.round) return round > clock.round;
  const rank = rankOf(place), reached = rankOfCount(clock.reached);
  return rank < reached || (rank === reached && place.side === "end");
}

/** The one rule for every turn start: a reminder comes up where its place was ahead before and is not after.
 * Edits, inserts and turns still owed leave the clock where it was, so they pass nothing. */
export function passedReminders(schedule: Pick<EncounterSchedule, "reminders" | "due">,
  before: ScheduleClock | null, after: ScheduleClock | null): PlannedReminder[] {
  const passed: PlannedReminder[] = [];
  if (!before || !after) return passed;
  for (let round = before.round; round <= after.round; round++) {
    passed.push(...schedule.reminders
      .filter(reminder => (reminder.repeat ? round >= reminder.round : round === reminder.round) &&
        isAhead(reminder, round, before) && !isAhead(reminder, round, after) && round > lastRoundOf(schedule, reminder.id))
      .sort(playOrder).map(({ id, ...reminder }) => ({ ...reminder, reminderId: id, round })));
  }
  return passed;
}

/** What to record for them, bound to the turn that began. */
export function dueReminders(state: DnD5eEncounterState, passed: PlannedReminder[], answers: readonly ReminderAnswer[] = []): DueReminder[] {
  const turn = state.roster?.schedule.occurrence?.id;
  return passed.map(item => ({ ...item, id: `${item.reminderId}:${item.round}:${turn}`,
    ...(answers.some(answer => answer.done && samePlan(answer, item)) && { settled: true as const }) }));
}

/** The same reminder, as it read, in the same round. */
export const samePlan = (a: Omit<ReminderAnswer, "done">, b: Omit<ReminderAnswer, "done">) =>
  a.reminderId === b.reminderId && a.round === b.round && a.revision === b.revision;

/** What the next advance of this board passes. The accepted one passes the same. */
export function forecastReminders(board: RosterState): PlannedReminder[] {
  const turn = replayTurn(board);
  return turn ? passedReminders(scheduleOf(board), scheduleClock(board), scheduleClock(turn.state)) : [];
}

/** The first round this place can still come up in. Null while the board does not say how far it came. */
export function firstOpenRound(place: Place, clock: ScheduleClock | null, lastRound = 0): number | null {
  if (!clock) return null;
  const round = Math.max(1, clock.round, lastRound + 1);
  return isAhead(place, round, clock) ? round : round + 1;
}

/** When it comes up next, or null once it no longer can. */
export function nextReminderRound(reminder: ScheduledReminder, clock: ScheduleClock | null, lastRound: number): number | null {
  const first = firstOpenRound(reminder, clock, lastRound);
  if (first === null || reminder.round >= first) return reminder.round;
  return reminder.repeat ? first : null;
}

export type ScheduleRefusal = "changed" | "passed" | "full" | "cleared";

/** The refusal as the GM reads it. */
export const scheduleRefusalText: Record<ScheduleRefusal, string> = {
  changed: "The schedule changed. Review it and try again.",
  passed: "That time has passed. Choose a later round.",
  full: `An encounter holds up to ${SCHEDULE_LIMITS.reminders} reminders. Stop one first.`,
  cleared: "This reminder is no longer pending.",
};

/** One GM change. Replaying an accepted one gives the same result. */
export function changeSchedule(state: DnD5eEncounterState, command: ScheduleCommand): EncounterSchedule | { refusal: ScheduleRefusal } {
  const schedule = scheduleOf(state);
  const { reminders } = schedule;
  const edits = schedule.edits + 1;
  if (command.type === "done") {
    return pendingReminders(schedule).some(item => item.id === command.dueId)
      ? { ...schedule, edits, done: [...schedule.done, command.dueId].sort() } : { refusal: "cleared" };
  }
  const current = reminders.find(reminder => reminder.id === command.id);
  if (command.type === "create" ? command.id !== schedule.nextId : current?.revision !== command.revision) return { refusal: "changed" };
  if (command.type === "stop") return { ...schedule, edits, reminders: reminders.filter(reminder => reminder !== current) };
  const { plan } = command;
  const first = firstOpenRound(plan, scheduleClock(state), lastRoundOf(schedule, command.id));
  if (first !== null && plan.round < first) return { refusal: "passed" };
  if (!current) {
    return reminders.length >= SCHEDULE_LIMITS.reminders ? { refusal: "full" }
      : { ...schedule, edits, nextId: schedule.nextId + 1, reminders: [...reminders, { ...plan, id: command.id, revision: 1 }] };
  }
  const next: ScheduledReminder = { ...plan, id: current.id, revision: current.revision + 1 };
  return { ...schedule, edits, reminders: reminders.map(reminder => reminder === current ? next : reminder) };
}

/** The reminders an encounter template brings into preparation, after those already there. They arrive with its
 * combatants, so this is no private edit and `edits` does not count it. */
export function planReminders(schedule: EncounterSchedule, plans: readonly ReminderPlan[]): EncounterSchedule {
  return { ...schedule, nextId: schedule.nextId + plans.length,
    reminders: [...schedule.reminders, ...plans.map((plan, index) => ({ ...plan, id: schedule.nextId + index, revision: 1 }))] };
}

const byPlay = (a: DueReminder, b: DueReminder) => a.round - b.round || playOrder(a, b) || a.reminderId - b.reminderId ||
  (a.id < b.id ? -1 : 1);

/** Record what came up. It applies the record alone and never looks at the turn again. */
export function recordDue(schedule: EncounterSchedule, { due }: RemindersDue): EncounterSchedule {
  const known = new Set(schedule.due.map(item => item.id));
  return { ...schedule, due: [...schedule.due, ...due.filter(item => !known.has(item.id))].sort(byPlay) };
}

/** A new run asks everything again. */
export const resetSchedule = (schedule: EncounterSchedule): EncounterSchedule => ({ ...schedule, due: [], done: [] });

export interface ScheduleKeys {
  reminders: number[];
  due: string[];
  done: string[];
}

/** Only the entries an operation touched, so unrelated schedule work survives its reversal. */
export type ScheduleSlice = Pick<EncounterSchedule, "reminders" | "due" | "done">;

export const scheduleSlice = (schedule: EncounterSchedule, keys: ScheduleKeys): ScheduleSlice => ({
  reminders: schedule.reminders.filter(({ id }) => keys.reminders.includes(id)),
  due: schedule.due.filter(({ id }) => keys.due.includes(id)),
  done: schedule.done.filter(id => keys.done.includes(id)),
});

export function replaceSchedule(schedule: EncounterSchedule, keys: ScheduleKeys, slice: ScheduleSlice, nextId: number): EncounterSchedule {
  return { ...schedule, nextId: Math.max(schedule.nextId, nextId),
    reminders: [...schedule.reminders.filter(({ id }) => !keys.reminders.includes(id)), ...slice.reminders].sort((a, b) => a.id - b.id),
    due: [...schedule.due.filter(({ id }) => !keys.due.includes(id)), ...slice.due].sort(byPlay),
    done: [...schedule.done.filter(id => !keys.done.includes(id)), ...slice.done].sort() };
}

export interface LinkedReserve {
  /** Still in reserve, of those linked. */
  waiting: number[];
  total: number;
  /** `active` once all of them are in the fight, `gone` when only some of the rest still are on the board. */
  status: "waiting" | "active" | "gone" | "missing";
}

/** Whoever of the linked entry is left. Nobody else is ever put in their place. */
export function linkedReserve(state: RosterState, { memberIds }: ReserveLink): LinkedReserve {
  const members = state.entityStates.filter(member => memberIds.includes(member.instanceId));
  const waiting = members.filter(member => member.inReserve && !member.inGrave).map(member => member.instanceId);
  const active = members.length === memberIds.length && members.every(member => !member.inReserve && !member.inGrave);
  return { waiting, total: memberIds.length, status: waiting.length ? "waiting" : active ? "active" : members.length ? "gone" : "missing" };
}

export interface ReminderPlace {
  /** The turns at its count, when there are any. */
  at: TurnSlot[];
  after?: TurnSlot;
  before?: TurnSlot;
}

/** Whose turns it falls between, by playing the board's own turns forward. A later round is taken to run like
 * the next one. Null when the board has no turn, or does not get there. */
export function reminderPlace(board: RosterState, timing: ReminderTiming): ReminderPlace | null {
  const probe: ScheduledReminder = { ...timing, repeat: false, id: 0, revision: 0, text: "",
    round: Math.min(timing.round, board.currentRound + 1) };
  const at: TurnSlot[] = [];
  let state = board;
  let found: ReminderPlace | undefined;
  for (;;) {
    const clock = scheduleClock(state);
    const turn = replayTurn(state);
    if (!clock || !turn) return null;
    const next = scheduleClock(turn.state)!;
    // Whoever was called in next acts at a count that is not their own.
    if (clock.round === probe.round && timing.count !== null && clock.reached === timing.count &&
        slotRank(state, turn.outgoing) === timing.count) at.push(turn.outgoing);
    if (passedReminders({ due: [], reminders: [probe] }, clock, next).length) {
      found = { at, after: turn.outgoing, before: turn.incoming };
    }
    if (next.round > probe.round || (found && rankOfCount(next.reached) < rankOf(timing))) return found ?? null;
    state = turn.state;
  }
}
