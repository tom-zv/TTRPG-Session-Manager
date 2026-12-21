import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { rosterState } from "./rosterReplay.js";
import { applyRosterChange } from "./roster.js";
import { currentSlot, turnSlots } from "./turnSlots.js";
import type { DnD5eEncounterState } from "../encounter.js";
import type { RosterChange, RosterState } from "./rosterTypes.js";

type Score = number | null;
const setup = (scores: Score[]): DnD5eEncounterState => state(scores.length, {
  phase: "setup",
  entityStates: scores.map((score, instanceId) => entity({
    instanceId, templateId: 100 + instanceId, initiative: score ?? 0, initiativeEntered: score !== null,
  })),
  initiativeOrder: scores.map((_, index) => index),
});
/** A recorded Start: `blanksLast` for the current rule, none for a journal written before it. */
function started(scores: Score[], blanksLast: boolean): RosterState {
  const board = setup(scores);
  DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: blanksLast ? { blanksLast: true } : {} });
  return rosterState(board);
}
const addScored = (initiative: number | null): RosterChange => ({
  type: "add", name: "Late", partyMember: false, initiativeEntered: initiative !== null,
  member: (({ instanceId: _id, ...rest }) => rest)(entity({ templateId: 900, initiative: initiative ?? 0 })),
});
const order = (board: RosterState) => turnSlots(board).map(slot => slot.memberIds[0]);

test("a blank-last Start remembers the rule and a Reset forgets it", () => {
  const board = started([10, -1, null], true);
  expect(board.roster.blanksLast).toBe(true);
  expect(board.initiativeOrder).toEqual([0, 1, 2]);
  expect(started([10, -1, null], false).roster.blanksLast).toBeUndefined();
  const reset = structuredClone(board);
  DnD5eEventProcessor.applyEvent(reset, { type: "resetEncounter", values: {} });
  expect(rosterState(reset).roster.blanksLast).toBeFalsy();
});

test("a turn added during the first turn keeps blanks behind a negative total", () => {
  const board = applyRosterChange(started([10, -1, null], true), addScored(5))!;
  expect(board.initiativeOrder).toEqual([0, 3, 1, 2]);
  expect(currentSlot(board)?.memberIds).toEqual([0]);
  expect(board.roster.schedule.remaining).toEqual(["actor:3", "actor:1", "actor:2"]);
});

test("the same insertion into a board recorded before the rule keeps its numeric order", () => {
  const board = applyRosterChange(started([10, -1, null], false), addScored(5))!;
  expect(board.initiativeOrder).toEqual([0, 3, 2, 1]);
  expect(board.roster.schedule.remaining).toEqual(["actor:3", "actor:2", "actor:1"]);
});

test("scoring or clearing a turn live moves it relative to the blanks", () => {
  const board = started([10, -1, null, null], true);
  const scored = applyRosterChange(board, { type: "initiative", instanceId: 3, initiative: -5 })!;
  expect(order(scored)).toEqual([0, 1, 3, 2]);
  const cleared = applyRosterChange(scored, { type: "initiative", instanceId: 1, initiative: null })!;
  expect(order(cleared)).toEqual([0, 3, 1, 2]);
  // An entered zero is a score, so it passes the blank that was stored before it.
  expect(order(applyRosterChange(board, { type: "initiative", instanceId: 3, initiative: 0 })!)).toEqual([0, 3, 1, 2]);
});

test("a tie swap keeps the negative total before the blank, and legacy replay keeps its order", () => {
  const current = started([10, 10, -1, null], true);
  expect(applyRosterChange(current, { type: "order", initiativeOrder: [1, 0, 2, 3] })?.initiativeOrder).toEqual([1, 0, 2, 3]);
  expect(applyRosterChange(current, { type: "order", initiativeOrder: [0, 1, 3, 2] })).toBeNull();
  const legacy = started([10, 10, -1, null], false);
  expect(legacy.initiativeOrder).toEqual([0, 1, 3, 2]);
  expect(applyRosterChange(legacy, { type: "order", initiativeOrder: [1, 0, 3, 2] })?.initiativeOrder).toEqual([1, 0, 3, 2]);
  expect(applyRosterChange(legacy, { type: "order", initiativeOrder: [1, 0, 2, 3] })).toBeNull();
});
