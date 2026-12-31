import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { expect, test } from "vitest";
import { entity, reactionSpent, spentReactions, state } from "../testSupport.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import type { RosterState } from "./rosterTypes.js";
import { advanceTurn, currentSlot, scheduledSuccessor, turnSlots, turnToken } from "./turnSlots.js";
import { restoreCombat } from "./restore.js";

function encounter(...rolls: number[]) {
  return normalizeRoster(state(rolls.length, {
    entityStates: rolls.map((initiative, instanceId) => entity({ instanceId, initiative })),
  }));
}

function next(board: RosterState) {
  const token = turnToken(board, "run")!;
  const transition = advanceTurn(board, "run", token)!;
  expect(transition.incoming).toEqual(scheduledSuccessor(board));
  expect(transition.incoming).toEqual(currentSlot(transition.state));
  expect(advanceTurn(transition.state, "run", token)).toBeNull();
  return transition.state;
}

test("At 10 Elara finishes once, the requested 18 acts once, then the original successor acts. A normal 16 waits.", () => {
  let board = encounter(20, 18, 16, 10, 7);
  board = applyRosterChange(board, { type: "park", memberIds: [1] })!;
  board = applyRosterChange(board, { type: "park", memberIds: [2] })!;
  board = next(board);
  const elara = turnToken(board, "run")!;
  board = applyRosterChange(board, { type: "deploy", memberIds: [2], timing: "normal", hidden: false })!;
  expect(scheduledSuccessor(board)?.initiative).toBe(7);
  board = applyRosterChange(board, { type: "deploy", memberIds: [1], timing: "actNext", hidden: true })!;
  expect(board.initiativeOrder).toEqual([0, 1, 2, 3, 4]);
  expect(currentSlot(board)?.initiative).toBe(10);
  expect(scheduledSuccessor(board)?.initiative).toBe(18);
  const advanced = advanceTurn(normalizeRoster(board), "run", elara)!;
  expect(advanced.outgoing.memberIds).toEqual([3]);
  expect(advanceTurn(advanced.state, "run", elara)).toBeNull();
  expect(advanced.incoming.memberIds).toEqual([1]);
  board = normalizeRoster(advanced.state);
  expect(scheduledSuccessor(board)?.initiative).toBe(7);
  board = next(board);
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([1, 7]);
  for (const roll of [20, 18, 16, 10, 7]) {
    board = next(board);
    expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([2, roll]);
  }
});

test("Act next at the last slot delays rollover until all committed insertions have acted, even below 10", () => {
  let board = encounter(18, 10, 5, 2);
  for (const id of [1, 2, 3]) board = applyRosterChange(board, { type: "park", memberIds: [id] })!;
  board = applyRosterChange(board, { type: "deploy", memberIds: [1], timing: "normal", hidden: false })!;
  board = next(board);
  board = applyRosterChange(board, { type: "park", memberIds: [0] })!;
  for (const id of [3, 0, 2]) {
    board = applyRosterChange(board, { type: "deploy", memberIds: [id], timing: "actNext", hidden: false })!;
  }
  for (const roll of [10, 2, 18, 5]) {
    expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([1, roll]);
    board = next(normalizeRoster(board));
  }
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([2, 18]);
  expect(scheduledSuccessor(board)?.initiative).toBe(10);
});

test("Changing initiative or splitting an acting group cannot replay a spent member or skip a pending turn", () => {
  let board = encounter(20, 12, 10, 7);
  board = applyRosterChange(board, { type: "group", memberIds: [1, 2], name: "Scouts", rollerId: 2 })!;
  board = next(board);
  const grant = turnToken(board, "run")!;
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: 1 })!;
  board = applyRosterChange(board, { type: "initiative", instanceId: 3, initiative: 25 })!;
  board = applyRosterChange(board, { type: "editGroup", groupId: 1, rollerId: 1 })!;
  expect(turnToken(board, "run")).toEqual(grant);
  expect(scheduledSuccessor(board)?.memberIds).toEqual([3]);
  board = applyRosterChange(board, { type: "split", memberIds: [1] })!;
  expect(advanceTurn(board, "run", grant)).toBeNull();
  expect(currentSlot(board)?.memberIds).toEqual([2]);
  board = next(board);
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([1, 25]);
  board = next(board);
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([2, 25]);
});

test("Burying the leader keeps its shared slot until the last active member leaves, then wraps only once", () => {
  let board = encounter(20, 10, 10);
  board = applyRosterChange(board, { type: "group", memberIds: [1, 2], name: "Guards", rollerId: 1 })!;
  board = next(board);
  const grant = turnToken(board, "run")!;
  board = applyRosterChange(board, { type: "bury", instanceId: 1 })!;
  expect([board.currentRound, currentSlot(board)?.memberIds]).toEqual([1, [2]]);
  expect(currentSlot(board)?.id).toBe(grant.slotId);
  expect(advanceTurn(board, "run", grant)).toBeNull();
  board = applyRosterChange(board, { type: "remove", instanceId: 2 })!;
  expect([board.currentRound, currentSlot(board)?.memberIds]).toEqual([2, [0]]);
  board = applyRosterChange(board, { type: "bury", instanceId: 0 })!;
  expect(turnSlots(board)).toEqual([]);
  expect(board.currentRound).toBe(2);
  expect(turnToken(board, "run")).toBeNull();
  expect(scheduledSuccessor(board)).toBeUndefined();
});

test("Run changes, hiding and revealing, and restoring an order all invalidate old grants on the same actor", () => {
  let board = encounter(10);
  const grant = turnToken(board, "run")!;
  expect(advanceTurn(board, "other", grant)).toBeNull();
  expect(advanceTurn(board, "run", undefined)).toBeNull();
  for (const hidden of [true, false]) board = applyRosterChange(board, { type: "edit", instanceId: 0, hidden })!;
  expect(advanceTurn(board, "run", grant)).toBeNull();
  const current = turnToken(board, "run")!;
  const restored = restoreCombat(board, { direction: "before", steps: [], advanceTurn: true })!;
  expect(advanceTurn(normalizeRoster(restored), "run", current)).toBeNull();
  expect(next(board).currentRound).toBe(2);
});

test("A normal deployment during an inserted turn uses the interrupted initiative and survives removal of the insert", () => {
  let board = encounter(20, 18, 15, 10, 8);
  for (const id of [1, 2]) board = applyRosterChange(board, { type: "park", memberIds: [id] })!;
  board = next(board);
  board = applyRosterChange(board, { type: "deploy", memberIds: [1], timing: "actNext", hidden: false })!;
  board = next(board);
  board = applyRosterChange(board, { type: "deploy", memberIds: [2], timing: "normal", hidden: false })!;
  expect(scheduledSuccessor(board)?.initiative).toBe(8);
  board = applyRosterChange(board, { type: "bury", instanceId: 1 })!;
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([1, 8]);
  board = next(board);
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([2, 20]);
  expect(scheduledSuccessor(board)?.initiative).toBe(15);
});

test("Removing the current actor follows the previous saved successor even when old initiative is unsorted", () => {
  const saved = normalizeRoster(state(3, { initiativeOrder: [0, 2, 1] }));
  const renamed = applyRosterChange(saved, { type: "edit", instanceId: 0, displayName: "Elara" })!;
  expect(renamed.initiativeOrder).toEqual(saved.initiativeOrder);
  const removed = applyRosterChange(renamed, { type: "remove", instanceId: 0 })!;
  expect([currentSlot(removed)?.memberIds, removed.currentRound]).toEqual([[2], 1]);
});

test("An accepted advance replays as an empty nextTurn, but missing or spent grants cannot advance again", () => {
  const board = encounter(20, 10, 7);
  const grouped = applyRosterChange(board, { type: "group", memberIds: [0, 1], rollerId: 0, name: "Pair" })!;
  const token = turnToken(grouped, "run")!;
  const accepted = advanceTurn(grouped, "run", token)!;
  expect(advanceTurn(grouped, "run", undefined)).toBeNull();
  expect(advanceTurn(grouped, "run", { ...token, slotId: "actor:0" })).toBeNull();
  DnD5eEventProcessor.applyEvent(grouped, { type: "nextTurn", values: {} });
  expect(grouped).toEqual(accepted.state);
  expect(grouped.currentTurn).toBe(2);
  DnD5eEventProcessor.applyEvent(grouped, { type: "nextTurn", values: {} });
  expect(currentSlot(grouped)?.id).toBe(token.slotId);
  expect(advanceTurn(grouped, "run", token)).toBeNull();
});

test("A new member inherits a spent group's turn even after the group moves below the cursor", () => {
  let board = encounter(18, 10, 7);
  board = applyRosterChange(board, { type: "group", memberIds: [0], rollerId: 0, name: "Scouts" })!;
  board = next(board);
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: 8 })!;
  DnD5eEventProcessor.applyEvent(board, { type: "rosterChange", values: {
    type: "add", member: entity({ initiative: 0 }), name: "Scout", partyMember: false, groupId: 1,
  } });
  expect(scheduledSuccessor(board)?.initiative).toBe(7);
  board = next(normalizeRoster(board));
  expect([board.currentRound, currentSlot(board)?.initiative]).toEqual([1, 7]);
  board = next(next(board));
  expect([board.currentRound, currentSlot(board)?.memberIds]).toEqual([2, [0, 3]]);
});

test("Only the members entering a turn refresh their reaction, a shared slot together, and a replay does the same", () => {
  let board = encounter(20, 15, 15, 10);
  board = applyRosterChange(board, { type: "group", memberIds: [1, 2], name: "Pair", rollerId: 1 })!;
  board = normalizeRoster(spentReactions(board, 0, 1, 2, 3));
  const token = turnToken(board, "run")!;
  const advanced = advanceTurn(board, "run", token)!;
  expect(advanced.incoming.memberIds).toEqual([1, 2]);
  // Nobody outside the incoming slot, including the one who just finished, refreshes early.
  expect(advanced.state.entityStates.map(member => [member.instanceId, reactionSpent(advanced.state, member.instanceId)])).toEqual(
    [[0, true], [1, false], [2, false], [3, true]]);
  const replayed = structuredClone(board);
  DnD5eEventProcessor.applyEvent(replayed, { type: "nextTurn", values: {} });
  expect(replayed.entityStates.map(member => reactionSpent(replayed, member.instanceId))).toEqual([true, false, false, true]);
  // The member who acted keeps what they spent until their own next turn.
  const later = next(normalizeRoster(advanced.state));
  expect(later.entityStates.map(member => reactionSpent(later, member.instanceId))).toEqual([true, false, false, false]);
});
