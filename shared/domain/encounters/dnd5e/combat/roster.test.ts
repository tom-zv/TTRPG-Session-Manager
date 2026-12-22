import fc from "fast-check";
import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { applyRosterChange, normalizeRoster, retainRosterAllocations } from "./roster.js";
import type { RosterChange, RosterState } from "./rosterTypes.js";
import { advanceTurn, currentSlot, scheduledSuccessor, turnSlots, turnToken } from "./turnSlots.js";

test("Legacy equal rolls, even zeroes with matching old group numbers, remain independent in saved tie order", () => {
  const legacy = state(3, { initiativeOrder: [2, 1, 2, 99, 0], currentTurn: 1,
    entityStates: [0, 1, 2].map(instanceId => entity({ instanceId, templateId: 10 + instanceId, initiative: 0, group: 1 })) });
  const board = normalizeRoster(legacy, new Set([11]));
  expect(board.initiativeOrder).toEqual([2, 1, 0]);
  expect(turnSlots(board).map(slot => slot.memberIds)).toEqual([[2], [1], [0]]);
  expect(board.entityStates.map(m => [m.initiativeEntered, m.affiliation])).toEqual([
    [true, "enemy"], [true, "party"], [true, "enemy"],
  ]);
  const reordered = applyRosterChange(board, { type: "order", initiativeOrder: [1, 0, 2] })!;
  expect(reordered.currentTurn).toBe(0);
  expect(scheduledSuccessor(reordered)?.memberIds).toEqual([0]);
  expect(normalizeRoster(reordered)).toEqual(reordered);
  expect(legacy.initiativeOrder).toEqual([2, 1, 2, 99, 0]);
});

test("Labels, affiliations and copy numbers survive burial, removal of the highest copy and an empty roster", () => {
  const add = { type: "add", member: entity({ initiative: 0 }), name: "Scout", partyMember: false } as const;
  let board = normalizeRoster(state(0, { phase: "setup", currentRound: 0 }));
  board = applyRosterChange(board, add)!;
  expect(board.entityStates[0].initiativeEntered).toBe(false);
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: 0 })!;
  board = applyRosterChange(board, add)!;
  expect(board.entityStates.map(m => m.displayName)).toEqual(["Scout 1", "Scout 2"]);
  board = applyRosterChange(board, { type: "edit", instanceId: 0, displayName: "Mira", privateLabel: "Spy", affiliation: "ally" })!;
  board = applyRosterChange(board, { type: "bury", instanceId: 0 })!;
  board = applyRosterChange(board, { type: "remove", instanceId: 1 })!;
  board = applyRosterChange(normalizeRoster(board), { ...add, inReserve: true })!;
  expect(board.initiativeOrder).toEqual([]);
  board = applyRosterChange(board, { type: "restore", instanceId: 0 })!;
  expect(board.entityStates[0]).toMatchObject({ displayName: "Mira", privateLabel: "Spy", affiliation: "ally", initiativeEntered: true });
  expect(board.entityStates[1].displayName).toBe("Scout 3");
  for (const id of [0, 2]) board = applyRosterChange(board, { type: "remove", instanceId: id })!;
  board = applyRosterChange(normalizeRoster(board), add)!;
  expect(board.entityStates[0]).toMatchObject({ instanceId: 3, displayName: "Scout 4" });
  expect(turnToken(board, "run")).toBeNull();
});

test("Merging mixed templates retains ordered members, a shared roll and distinct identities across splits", () => {
  let board = normalizeRoster(state(5));
  board = applyRosterChange(board, { type: "group", memberIds: [2, 0], name: "A", rollerId: 0 })!;
  board = applyRosterChange(board, { type: "group", memberIds: [3, 4], name: "B", rollerId: 4 })!;
  board = applyRosterChange(board, { type: "join", groupId: 1, memberIds: [3, 4] })!;
  expect(board.roster.groups).toHaveLength(1);
  expect(board.initiativeOrder).toEqual([2, 0, 3, 4, 1]);
  expect(board.entityStates.map(m => m.initiative)).toEqual([20, 19, 20, 20, 20]);
  expect(applyRosterChange(board, { type: "order", initiativeOrder: [2, 0, 1, 3, 4] })).toBeNull();
  expect(applyRosterChange(board, { type: "join", groupId: 1, memberIds: [1, 1] })).toBeNull();
  board = applyRosterChange(board, { type: "split", memberIds: [0, 4] })!;
  expect(board.roster.groups[0].rollerId).toBe(2);
  board = applyRosterChange(board, { type: "group", memberIds: [0, 4], name: "C", rollerId: 4 })!;
  expect(board.roster.groups.map(g => g.id)).toEqual([1, 3]);
});

test("Deploying part of a reserve keeps the waiting identity, shares the inserted turn and preserves prefilled data", () => {
  let board = normalizeRoster(state(5));
  board.entityStates[1].currentHp = 4;
  board = applyRosterChange(board, { type: "group", memberIds: [1, 2, 3], name: "Archers", rollerId: 2 })!;
  board = applyRosterChange(board, { type: "park", memberIds: [1, 2, 3] })!;
  expect(board.initiativeOrder).toEqual([0, 4]);
  expect(applyRosterChange(board, { type: "join", groupId: 1, memberIds: [0] })).toBeNull();
  expect(applyRosterChange(board, { type: "deploy", memberIds: [1, 4], hidden: false, timing: "normal" })).toBeNull();
  const deployed = applyRosterChange(board, { type: "deploy", memberIds: [2, 1], hidden: true, timing: "actNext" })!;
  expect(board.roster.groups[0].memberIds).toEqual([1, 2, 3]);
  expect(deployed.roster.groups[0]).toMatchObject({ id: 1, memberIds: [3], rollerId: 3 });
  expect(deployed.entityStates[1]).toMatchObject({ currentHp: 4, hidden: true, inReserve: false });
  expect(scheduledSuccessor(deployed)).toMatchObject({ id: "group:2", memberIds: [1, 2] });
  const inserted = advanceTurn(deployed, "run", turnToken(deployed, "run")!)!;
  expect(inserted.incoming.memberIds).toEqual([1, 2]);
  expect(scheduledSuccessor(inserted.state)?.memberIds).toEqual([4]);
});

function checkOrder(board: RosterState) {
  const active = board.entityStates.filter(m => !m.inGrave && !m.inReserve).map(m => m.instanceId);
  const slots = turnSlots(board);
  expect([...board.initiativeOrder].sort()).toEqual(active.sort());
  expect(slots.flatMap(slot => slot.memberIds)).toEqual(board.initiativeOrder);
  expect(new Set(slots.map(slot => slot.id)).size).toBe(slots.length);
  for (const group of board.roster.groups) {
    const live = group.memberIds.filter(id => active.includes(id));
    expect(slots.find(slot => slot.memberIds.includes(live[0]))?.memberIds ?? []).toEqual(live);
  }
  expect(currentSlot(board)?.memberIds[0]).toBe(board.initiativeOrder[board.currentTurn]);
}

test("Random joins, splits, burials, reserves and initiative edits keep one contiguous occurrence per active instance", () => {
  const action = fc.record({ type: fc.constantFrom("group", "join", "split", "bury", "restore", "initiative", "park", "deploy"),
    id: fc.nat(5), other: fc.nat(5), roll: fc.integer({ min: -1, max: 22 }) });
  fc.assert(fc.property(fc.array(action, { minLength: 12, maxLength: 40 }), changes => {
    let board = normalizeRoster(state(6));
    for (const { type, id, other, roll } of changes) {
      const group = board.roster.groups.find(item => item.memberIds.includes(other));
      const change: RosterChange = type === "group" ? { type, memberIds: [id, other], name: "Pair", rollerId: id }
        : type === "join" ? { type, memberIds: [id], groupId: group?.id ?? 1 }
        : type === "split" || type === "park" ? { type, memberIds: [id] }
        : type === "deploy" ? { type, memberIds: [id], hidden: false, timing: "actNext" }
        : type === "initiative" ? { type, instanceId: id, initiative: roll }
        : { type, instanceId: id };
      board = applyRosterChange(board, change) ?? board;
      checkOrder(board);
      expect(normalizeRoster(board)).toEqual(board);
    }
  }), { numRuns: 50 });
});

test("Undoing an addition and group restores their absence without releasing copy or group numbers", () => {
  const add = { type: "add", member: entity(), name: "Guard", partyMember: false } as const;
  const initial = normalizeRoster(state(1));
  const added = applyRosterChange(initial, add)!;
  const live = applyRosterChange(added, { type: "group", memberIds: [0, 1], name: "Guards", rollerId: 0 })!;
  const restored = retainRosterAllocations(initial, live);
  expect(restored.initiativeOrder).toEqual([0]);
  const replacement = applyRosterChange(restored, add)!;
  expect(replacement.entityStates[1]).toMatchObject({ instanceId: 2, displayName: "Guard 3" });
  const regrouped = applyRosterChange(replacement, { type: "group", memberIds: [0, 2], name: "Guards", rollerId: 0 })!;
  expect(currentSlot(regrouped)?.id).not.toBe(currentSlot(live)?.id);
});
