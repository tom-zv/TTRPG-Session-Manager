import { expect, test } from "vitest";
import { state } from "../testSupport.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import { effectClock, scheduledBoundaries, tickClock } from "./timing.js";

test("a one-round clock set mid-round waits for the chosen boundary next round, even for an upcoming actor", () => {
  let board = normalizeRoster(state(3, { currentRound: 3, currentTurn: 1 }));
  let clock = effectClock({ kind: "rounds", count: 1, anchor: { instanceId: 2 }, boundary: "end" }, board)!;
  const next = effectClock({ kind: "nextTurn", anchor: "target", boundary: "start" }, board, undefined, 2)!;
  expect(tickClock(next, scheduledBoundaries(board, { type: "advance" })[1]).remaining).toBe(0);
  for (let i = 0; i < 4; i++) {
    const events = scheduledBoundaries(board, { type: "advance" });
    clock = events.reduce(tickClock, clock);
    board = events[1].board;
    expect(clock.remaining).toBe(1);
  }
  expect(board.currentRound).toBe(4);
  expect(tickClock(clock, scheduledBoundaries(board, { type: "advance" })[0]).remaining).toBe(0);
});

test("the current actor finishes once before a tail insert, then the next turn ends after rollover", () => {
  const board = normalizeRoster(state(2, { currentTurn: 1 }));
  const parked = applyRosterChange(board, { type: "park", memberIds: [0] })!;
  const inserted = applyRosterChange(parked, { type: "deploy", memberIds: [0], hidden: true, timing: "actNext" })!;
  expect(scheduledBoundaries(parked, { type: "roster", after: inserted })).toEqual([]);
  let clock = effectClock({ kind: "nextTurn", anchor: "source", boundary: "end" }, inserted, 1)!;
  let tail = effectClock({ kind: "nextTurn", anchor: "source", boundary: "start" }, inserted, 0)!;
  const first = scheduledBoundaries(inserted, { type: "advance" });
  expect(first.map(e => [e.boundary, e.slot.memberIds, e.board.currentRound])).toEqual([
    ["end", [1], 1], ["start", [0], 1],
  ]);
  tail = first.reduce(tickClock, tail);
  expect(tail.remaining).toBe(0);
  clock = first.reduce(tickClock, clock);
  expect(clock.remaining).toBe(1);
  const second = scheduledBoundaries(first[1].board, { type: "advance" });
  expect(second[1].board.currentRound).toBe(2);
  expect(second[1].slot.memberIds).toEqual([0]);
  const third = scheduledBoundaries(second[1].board, { type: "advance" });
  clock = [...second, ...third].reduce(tickClock, clock);
  expect(clock.remaining).toBe(1);
  expect(tickClock(clock, scheduledBoundaries(third[1].board, { type: "advance" })[0]).remaining).toBe(0);
});

test("a replacement representative, a changed grant and a correction do not spend a shared turn", () => {
  const group = applyRosterChange(normalizeRoster(state()), {
    type: "group", name: "Scouts", memberIds: [0, 1], rollerId: 0,
  })!;
  const hidden = applyRosterChange(group, { type: "edit", instanceId: 0, hidden: true })!;
  const survivor = applyRosterChange(hidden, { type: "bury", instanceId: 0 })!;
  expect(survivor.turnGeneration).toBeGreaterThan(group.turnGeneration);
  expect(scheduledBoundaries(group, { type: "roster", after: hidden })).toEqual([]);
  expect(scheduledBoundaries(hidden, { type: "roster", after: survivor })).toEqual([]);
  const lost = applyRosterChange(survivor, { type: "bury", instanceId: 1 })!;
  expect(scheduledBoundaries(survivor, { type: "roster", after: lost }).map(e => e.slot.memberIds)).toEqual([[1], [2]]);
  expect(scheduledBoundaries(lost, { type: "restore", after: group })).toEqual([]);
});

test("until the end of the turn being played is over with it, and until the next one is not", () => {
  const board = normalizeRoster(state(2)), [end] = scheduledBoundaries(board, { type: "advance" });
  const after = (current?: true) => tickClock(effectClock({ kind: "nextTurn", anchor: "target", boundary: "end", ...(current && { current }) }, board, 1, 0)!, end).remaining;
  expect([after(true), after()]).toEqual([0, 1]);
});
