import { describe, expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "../events/types.js";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { entity, state, withExtraTurn } from "../testSupport.js";
import {
  changeSchedule, dueReminders, forecastReminders, lastRoundOf, linkedReserve, nextReminderRound, passedReminders, pendingReminders, recordDue, reminderPlace, scheduleClock, scheduleOf,
  type ReminderPlan, type ScheduleCommand,
} from "./encounterSchedule.js";
import type { ResolvedRosterChange } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { currentSlot } from "./turnSlots.js";

type Score = number | null;
type When = [count: number | null, side: "start" | "end", round?: number, repeat?: boolean];

const label = ([count, side, round = 0]: When) => `${round} ${count ?? "round"} ${side}`;
const plan = ([count, side, round = 1, repeat = false]: When): ReminderPlan => ({ text: label([count, side, round]), round, repeat, count, side });

const setup = (...scores: Score[]) => normalize(state(scores.length, {
  phase: "setup", currentRound: 0,
  entityStates: scores.map((score, instanceId) => entity({
    instanceId, templateId: 100 + instanceId, initiative: score ?? 0, initiativeEntered: score !== null })),
}));

/** As the server commits one event: apply it, pass what it reached, then record that. */
function step(board: RosterState, event: DnD5eEncounterEvent) {
  const next = structuredClone(board);
  DnD5eEventProcessor.applyEvent(next, event);
  const passed = passedReminders(scheduleOf(next), scheduleClock(board), scheduleClock(next));
  if (passed.length) DnD5eEventProcessor.applyEvent(next, { type: "remindersDue", values: { due: dueReminders(next, passed) } });
  return { board: normalize(JSON.parse(JSON.stringify(next))), passed: passed.map(item => item.text) };
}
const change = (board: RosterState, values: ResolvedRosterChange) => step(board, { type: "rosterChange", values });
const start = (board: RosterState) => step(board, { type: "startCombat", values: { blanksLast: true } });

/** One accepted advance, which must pass what was forecast for it. */
function advance(board: RosterState) {
  const forecast = forecastReminders(board).map(item => item.text);
  const next = step(board, { type: "nextTurn", values: {} });
  expect(next.passed).toEqual(forecast);
  return next;
}

function schedule(board: RosterState, ...plans: When[]) {
  for (const when of plans) {
    DnD5eEventProcessor.applyEvent(board, { type: "schedule", values: { type: "create", id: scheduleOf(board).nextId, plan: plan(when) } });
  }
  return board;
}

/** What each of the next advances passes. */
function play(board: RosterState, turns: number) {
  const passed: string[][] = [];
  for (let i = 0; i < turns; i++) {
    const next = advance(board);
    passed.push(next.passed);
    board = next.board;
  }
  return { board, passed };
}

const running = (scores: Score[], ...plans: When[]) => start(schedule(setup(...scores), ...plans)).board;

describe("what an advance passes", () => {
  test("brackets a tie once and passes both sides of a count nobody acts at", () => {
    const plans: When[] = [[20, "end", 1], [20, "start", 1]];
    expect(play(running([22, 17], ...plans), 1).passed).toEqual([["1 20 start", "1 20 end"]]);
    expect(play(running([22, 20, 20, 17], ...plans), 3).passed).toEqual([["1 20 start"], [], ["1 20 end"]]);
  });

  test("finishes one round before opening the next, in the order they were made at one place", () => {
    const board = running([22, 8], [5, "end", 1], [null, "end", 1], [null, "start", 2], [25, "start", 2], [22, "start", 2], [22, "end", 2]);
    expect(play(board, 3).passed).toEqual([[], ["1 5 end", "1 round end", "2 round start", "2 25 start", "2 22 start"], ["2 22 end"]]);
    const twice = scheduleOf(schedule(setup(22, 8), [null, "start", 1], [null, "start", 1])).reminders.map(({ id }) => id);
    expect(start(schedule(setup(22, 8), [null, "start", 1], [null, "start", 1])).board.schedule!.due.map(item => item.reminderId)).toEqual(twice);
  });

  test("comes to every count before the first turn without a score, and to the round's end after the last", () => {
    const board = running([1, 0, -1, null, null], [0, "start", 1], [-2, "end", 1], [null, "end", 1]);
    expect(play(board, 5).passed).toEqual([["1 0 start"], [], ["1 -2 end"], [], ["1 round end"]]);
  });

  test("with nobody scored, passes the round's start and all counts before its first turn", () => {
    const board = running([null, null], [null, "end", 1], [null, "start", 2], [20, "start", 2], [-2, "end", 2]);
    expect(play(board, 3).passed).toEqual([[], ["1 round end", "2 round start", "2 20 start", "2 -2 end"], []]);
  });

  test("a repeating reminder comes up once a round, from the round it starts in", () => {
    const { board, passed } = play(running([22, 17], [20, "end", 2, true]), 7);
    expect(passed.map(item => item.length)).toEqual([0, 0, 1, 0, 1, 0, 1]);
    expect(board.schedule!.due.map(item => item.round)).toEqual([2, 3, 4]);
  });

  test("both turns of one boss are turns of their own", () => {
    const board = start(schedule(withExtraTurn(setup(20, 15), 0, 10), [20, "end", 1], [10, "start", 1], [10, "end", 1])).board;
    expect(play(board, 3).passed).toEqual([["1 20 end"], ["1 10 start"], ["1 10 end"]]);
  });
});

test("Start passes the opening of the round, the counts above the first actor and that actor's own start", () => {
  const plans: When[] = [[null, "start", 1], [25, "end", 1], [17, "start", 1], [17, "end", 1], [null, "start", 2]];
  expect(start(schedule(setup(17, 8), ...plans)).passed).toEqual(["1 round start", "1 25 end", "1 17 start"]);
  expect(start(schedule(setup(null, null), ...plans)).passed).toEqual(["1 round start", "1 25 end", "1 17 start", "1 17 end"]);
});

describe("turns that change under way", () => {
  /** A reserve member at 6 joins a fight of 22 and 17. */
  const reinforced = (score = 6) => {
    const board = setup(22, 17, score);
    board.entityStates[2].inReserve = true;
    return start(schedule(normalize(board), [20, "end", 1], [22, "end", 1])).board;
  };

  test("holds the count for everyone who acts next, then goes on from it", () => {
    let { board, passed } = change(reinforced(), { type: "deploy", memberIds: [2], timing: "actNext" });
    expect(passed).toEqual([]);
    ({ board, passed } = advance(board));
    expect([currentSlot(board)?.id, passed]).toEqual(["actor:2", []]);
    ({ board, passed } = advance(board));
    expect([currentSlot(board)?.id, passed]).toEqual(["actor:1", ["1 22 end", "1 20 end"]]);
    expect(advance(board).passed).toEqual([]);
  });

  test("an ordinary arrival at 21 takes the count with it", () => {
    let { board, passed } = change(reinforced(21), { type: "deploy", memberIds: [2], timing: "normal" });
    ({ board, passed } = advance(board));
    expect(passed).toEqual(["1 22 end"]);
    expect(advance(board).passed).toEqual(["1 20 end"]);
  });

  const rescore = (board: RosterState, instanceId: number, initiative: number) => {
    const next = change(board, { type: "initiative", instanceId, initiative });
    expect(next.passed).toEqual([]);
    return next.board;
  };

  test("lowering the turn being taken still passes what lies below the count it began at", () => {
    expect(advance(rescore(running([22, 17], [20, "end", 1]), 0, 11)).passed).toEqual(["1 20 end"]);
  });

  test("a turn still owed above the count reopens nothing", () => {
    let { board } = play(running([14, 8, 2], [18, "start", 1], [10, "end", 1]), 0);
    board = rescore(board, 1, 19);
    const owed = advance(board);
    expect([currentSlot(owed.board)?.id, owed.passed]).toEqual(["actor:1", []]);
    expect(advance(owed.board).passed).toEqual(["1 10 end"]);
  });

  test("a new last turn in the tie moves its end", () => {
    const board = rescore(advance(running([22, 20, 17], [20, "end", 1])).board, 2, 20);
    expect(play(board, 2).passed).toEqual([[], ["1 20 end"]]);
  });

  test("losing the acting turn passes what an advance would have", () => {
    const board = running([22, 17], [20, "start", 1]);
    expect(step(board, { type: "moveToGrave", values: { targetId: 0 } }).passed).toEqual(["1 20 start"]);
    expect(step(board, { type: "removeEntity", values: { instanceId: 0 } }).passed).toEqual(["1 20 start"]);
    expect(step(board, { type: "moveToGrave", values: { targetId: 1 } }).passed).toEqual([]);
  });

  test("an emptied fight goes on from the count it stopped at, also into the next round", () => {
    const board = running([22, 17], [20, "start", 1], [null, "end", 1], [null, "start", 2]);
    let { board: empty, passed } = step(board, { type: "moveToGrave", values: { targetId: 1 } });
    ({ board: empty, passed } = step(empty, { type: "moveToGrave", values: { targetId: 0 } }));
    expect([currentSlot(empty), passed]).toEqual([undefined, []]);
    const later = step(empty, { type: "restoreFromGrave", values: { targetId: 1, hp: 5 } });
    expect([later.board.currentRound, later.passed]).toEqual([1, ["1 20 start"]]);
    const wrapped = step(empty, { type: "restoreFromGrave", values: { targetId: 0, hp: 5 } });
    expect([wrapped.board.currentRound, wrapped.passed]).toEqual([2, ["1 20 start", "1 round end", "2 round start"]]);
  });

  test("a turn from before occurrences were stored passes nothing", () => {
    const board = running([22, 17], [20, "start", 1]);
    delete board.roster.schedule.occurrence;
    expect(forecastReminders(board)).toEqual([]);
  });
});

describe("the GM's changes", () => {
  const edit = (board: RosterState, when: When, id = 1) => {
    const { revision } = scheduleOf(board).reminders.find(reminder => reminder.id === id)!;
    return changeSchedule(board, { type: "edit", id, revision, plan: plan(when) });
  };
  const edited = (board: RosterState, when: When) => {
    const next = edit(board, when);
    if ("refusal" in next) throw new Error(next.refusal);
    return { ...board, schedule: next };
  };

  test("a time that has passed needs a later round, on either side of a tie", () => {
    const board = play(running([22, 20, 17], [5, "start", 1]), 1).board;
    expect(edit(board, [20, "start", 1])).toEqual({ refusal: "passed" });
    expect(edit(board, [20, "end", 1])).toMatchObject({ reminders: [{ revision: 2 }] });
    expect(edit(board, [20, "start", 2])).toMatchObject({ reminders: [{ round: 2 }] });
    expect(edit(board, [null, "start", 1])).toEqual({ refusal: "passed" });
  });

  test("moving one that already came up this round cannot bring it up twice, and leaves what is pending as it was", () => {
    const board = play(running([22, 20, 17], [20, "start", 1, true]), 1).board;
    expect(edit(board, [20, "end", 1, true])).toEqual({ refusal: "passed" });
    const { board: later, passed } = play(edited(board, [20, "end", 2, true]), 5);
    expect(passed.flat()).toEqual(["2 20 end"]);
    expect(later.schedule!.due.map(({ round, side }) => [round, side])).toEqual([[1, "start"], [2, "end"]]);
  });

  test("stopping leaves what is pending, and Done clears one occurrence alone", () => {
    const board = play(running([22, 17], [20, "end", 1, true]), 3).board;
    const [first, second] = board.schedule!.due;
    const accept = (command: ScheduleCommand) => {
      const next = changeSchedule(board, command);
      if ("refusal" in next) throw new Error(next.refusal);
      return next;
    };
    const stopped = accept({ type: "stop", id: 1, revision: 1 });
    expect([stopped.reminders, pendingReminders(stopped)]).toEqual([[], [first, second]]);
    const done = accept({ type: "done", dueId: first.id });
    expect([done.reminders, pendingReminders(done)]).toEqual([board.schedule!.reminders, [second]]);
    expect(changeSchedule({ ...board, schedule: done }, { type: "done", dueId: first.id })).toEqual({ refusal: "cleared" });
  });

  test("an old send adds or changes nothing", () => {
    const board = running([22, 17], [20, "end", 1]);
    expect(changeSchedule(board, { type: "create", id: 1, plan: plan([5, "end"]) })).toEqual({ refusal: "changed" });
    const next = edited(board, [5, "end", 1]);
    expect(changeSchedule(next, { type: "stop", id: 1, revision: 1 })).toEqual({ refusal: "changed" });
  });

  test("Reset asks everything again and forgets what was pending", () => {
    const { board } = play(running([22, 17], [20, "end", 1]), 1);
    DnD5eEventProcessor.applyEvent(board, { type: "resetEncounter", values: {} });
    expect(board.schedule).toEqual({ nextId: 2, due: [], done: [], edits: 1, reminders: [{ ...plan([20, "end", 1]), id: 1, revision: 1 }] });
  });
});

test("an answer given in the review never reaches Pending, and a repeated record adds nothing", () => {
  const board = running([22, 17], [20, "start", 1], [20, "end", 1]);
  const [first, second] = forecastReminders(board);
  const due = dueReminders(board, [first, second], [{ ...first, done: true }, second]);
  const next = recordDue(board.schedule!, { due });
  expect(pendingReminders(next).map(item => item.side)).toEqual(["end"]);
  expect(recordDue(next, { due })).toEqual(next);
});

test("the next time says when it comes up, or that it no longer can", () => {
  const board = play(running([22, 17], [20, "end", 1, true], [20, "start", 1], [5, "end", 3]), 1).board;
  const { reminders } = board.schedule!;
  expect(reminders.map(reminder => nextReminderRound(reminder, scheduleClock(board), lastRoundOf(board.schedule!, reminder.id))))
    .toEqual([2, null, 3]);
});

test("a place is named by the turns around it", () => {
  const board = running([22, 20, 20, 17, null]);
  const names = (when: When) => {
    const place = reminderPlace(board, plan(when));
    return place && [place.at.map(slot => slot.id), place.after?.id, place.before?.id];
  };
  expect(names([20, "start", 1])).toEqual([["actor:1", "actor:2"], "actor:0", "actor:1"]);
  expect(names([20, "end", 1])).toEqual([["actor:1", "actor:2"], "actor:2", "actor:3"]);
  expect(names([5, "end", 1])).toEqual([[], "actor:3", "actor:4"]);
  expect(names([null, "end", 1])).toEqual([[], "actor:4", "actor:0"]);
  expect(names([22, "start", 9])).toEqual([["actor:0"], "actor:4", "actor:0"]);
  expect(names([22, "start", 1])).toBeNull();
  expect(reminderPlace(setup(20), plan([20, "start"]))).toBeNull();
});

test("someone called in next is not at the count they act on", () => {
  const board = running([22, 20, 20, 6]);
  const called = structuredClone(advance(board).board);
  called.entityStates[3].inReserve = true;
  const acting = change(normalize(called), { type: "deploy", memberIds: [3], timing: "actNext" } as ResolvedRosterChange).board;
  const inserted = advance(acting).board;
  expect(currentSlot(inserted)?.id).toBe("actor:3");
  expect(scheduleClock(inserted)?.reached).toBe(20);
  expect(reminderPlace(inserted, plan([20, "end", 1]))?.at.map(slot => slot.id)).toEqual(["actor:2"]);
});

test("a link follows its own members and no one else", () => {
  const board = setup(22, 10, 10, 10);
  for (const id of [1, 2, 3]) board.entityStates[id].inReserve = true;
  const link = { entry: "actor:1", name: "Scouts", memberIds: [1, 2] } as const;
  const status = () => linkedReserve(board, { ...link, memberIds: [...link.memberIds] });
  expect(status()).toEqual({ waiting: [1, 2], total: 2, status: "waiting" });
  board.entityStates[1].inReserve = false;
  expect(status()).toEqual({ waiting: [2], total: 2, status: "waiting" });
  board.entityStates[2].inReserve = false;
  expect(status()).toMatchObject({ waiting: [], status: "active" });
  board.entityStates[1].inGrave = true;
  expect(status()).toMatchObject({ waiting: [], status: "gone" });
  board.entityStates = [board.entityStates[0], board.entityStates[3]];
  expect(status()).toMatchObject({ waiting: [], status: "missing" });
});
