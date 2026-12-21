import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { rosterState } from "./rosterReplay.js";
import { moveInTie, openingTurns, placeByDexterity, resetTie, tieRuns } from "./openingOrder.js";
import { sortedInitiativeOrder } from "../initiative.js";
import { applyRosterChange } from "./roster.js";
import { turnSlots } from "./turnSlots.js";
import type { DnD5eEncounterState } from "../encounter.js";

type Score = number | null;
const board = (scores: Score[], extra: Partial<DnD5eEncounterState> = {}) => state(scores.length, {
  phase: "setup",
  entityStates: scores.map((score, instanceId) => entity({
    instanceId, templateId: 100 + instanceId, initiative: score ?? 0, initiativeEntered: score !== null,
  })),
  initiativeOrder: scores.map((_, i) => i),
  ...extra,
});
const dex = (...scores: (number | null)[]) => new Map(scores.map((dexterity, i) => [100 + i, { dexterity }]));

test("an entered zero precedes a negative total and a blank follows both", () => {
  const order = openingTurns(rosterState(board([null, -1, 0, 5]))).map(turn => turn.slot.memberIds[0]);
  expect(order).toEqual([3, 2, 1, 0]);
  expect(sortedInitiativeOrder(board([null, -1, 0, 5]), true)).toEqual([3, 2, 1, 0]);
  // A board recorded before the rule keeps sorting a blank as a zero.
  expect(sortedInitiativeOrder(board([null, -1, 0, 5]))).toEqual([3, 0, 2, 1]);
});

test("blanks and tied totals keep their stored order", () => {
  const stored = board([null, 12, null, 12], { initiativeOrder: [3, 2, 1, 0] });
  expect(openingTurns(rosterState(stored)).map(turn => turn.slot.memberIds[0])).toEqual([3, 1, 2, 0]);
  expect(tieRuns(openingTurns(rosterState(stored))).map(run => run.map(turn => turn.slot.memberIds[0]))).toEqual([[3, 1]]);
});

test("a turn takes its place in a tie by full Dexterity and holds when its own is unknown", () => {
  const tie = rosterState(board([12, 12, 12]));
  // DEX 15 beats 14 even though both have the same modifier.
  expect(placeByDexterity(tie, "actor:1", dex(14, 15, 10))).toEqual([1, 0, 2]);
  expect(placeByDexterity(tie, "actor:2", dex(14, 15, 16))).toEqual([2, 0, 1]);
  expect(placeByDexterity(tie, "actor:1", dex(14, null, 10))).toEqual([0, 1, 2]);
  // A deliberate order of the other turns is not rearranged to match their scores.
  const reversed = rosterState(board([12, 12, 12], { initiativeOrder: [1, 0, 2] }));
  expect(placeByDexterity(reversed, "actor:2", dex(15, 14, 10))).toEqual([1, 0, 2]);
  expect(placeByDexterity(reversed, "actor:2", dex(15, 14, 14.5))).toEqual([2, 1, 0]);
});

test("a shared turn is placed by the DEX of its roller", () => {
  const grouped = rosterState(board([12, 12, 12], {
    roster: { version: 1, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
      groups: [{ id: 1, name: "Scouts", memberIds: [1, 2], rollerId: 2, initiative: 12, initiativeEntered: true }] },
  }));
  expect(placeByDexterity(grouped, "group:1", dex(10, 18, 14))).toEqual([1, 2, 0]);
  expect(placeByDexterity(grouped, "group:1", dex(10, 18, 8))).toEqual([0, 1, 2]);
});

test("a swap or a reset only moves turns that share an entered total, and a blank zero stays out of the way", () => {
  const tied = rosterState(board([0, null, 0, -1], { initiativeOrder: [0, 1, 2, 3] }));
  expect(moveInTie(tied, "actor:2", -1)).toEqual([2, 0, 1, 3]);
  expect(moveInTie(tied, "actor:0", -1)).toBeNull();
  expect(moveInTie(tied, "actor:1", 1)).toBeNull();
  const three = rosterState(board([12, 12, 12]));
  expect(resetTie(three, "actor:0", dex(10, 18, null))).toEqual([1, 0, 2]);
  expect(resetTie(rosterState(board([12, 5])), "actor:0", dex(10, 18))).toBeNull();
  // An entered 0 goes ahead of a blank zero that was stored first, never through a negative total.
  expect(placeByDexterity(rosterState(board([null, 0, -1], { initiativeOrder: [0, 1, 2] })), "actor:1", dex(10, 12, 10)))
    .toEqual([0, 1, 2]);
});

test("equal Dexterity keeps the stored order, whichever of the pair is placed", () => {
  const pair = rosterState(board([12, 12]));
  expect(placeByDexterity(pair, "actor:0", dex(15, 15))).toEqual([0, 1]);
  expect(placeByDexterity(pair, "actor:1", dex(15, 15))).toEqual([0, 1]);
  const swapped = rosterState(board([12, 12], { initiativeOrder: [1, 0] }));
  expect(placeByDexterity(swapped, "actor:0", dex(15, 15))).toEqual([1, 0]);
});

test("a known turn takes a known place and an unknown turn between them never moves", () => {
  const tie = rosterState(board([12, 12, 12]));
  expect(placeByDexterity(tie, "actor:2", dex(14, null, 15))).toEqual([2, 1, 0]);
  expect(placeByDexterity(tie, "actor:0", dex(15, null, 14))).toEqual([0, 1, 2]);
  // Turns at other totals and the order of the rest do not change.
  const mixed = rosterState(board([14, 12, null, 12, 3], { initiativeOrder: [0, 1, 2, 3, 4] }));
  expect(placeByDexterity(mixed, "actor:3", dex(10, 10, 10, 18, 10))).toEqual([0, 3, 2, 1, 4]);
});

test("the two places of one combatant and a split after its source follow the group roller", () => {
  // Two copies of one template share a DEX and keep the order they arrived in.
  const copies = rosterState(board([12, 12], { entityStates: [0, 1].map(instanceId => entity({
    instanceId, templateId: 100, initiative: 12, initiativeEntered: true })) }));
  expect(placeByDexterity(copies, "actor:1", new Map([[100, { dexterity: 13 }]]))).toEqual([0, 1]);
  // A group is placed by its roller, and its members split off stay directly after their source.
  const roster = { version: 1 as const, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
    groups: [{ id: 1, name: "Scouts", memberIds: [0, 1], rollerId: 1, initiative: 12, initiativeEntered: true }] };
  const grouped = rosterState(board([12, 12, 12], { roster }));
  expect(placeByDexterity(grouped, "group:1", dex(8, 17, 12))).toEqual([0, 1, 2]);
  const split = applyRosterChange(grouped, { type: "split", memberIds: [1] })!;
  expect(split.initiativeOrder).toEqual([0, 1, 2]);
  expect(turnSlots(split).map(slot => slot.id)).toEqual(["group:1", "actor:1", "actor:2"]);
  expect(placeByDexterity(split, "actor:1", dex(8, 17, 12))).toEqual([1, 0, 2]);
});
