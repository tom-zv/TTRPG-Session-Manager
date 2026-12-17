import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { replayRosterChange } from "./rosterReplay.js";
import fc from "fast-check";
import { expect, test } from "vitest";
import { state } from "../testSupport.js";
import { restoreCombat, type CombatRestore } from "./restore.js";

test("Undo and redo round-trip HP without replacing unrelated changes on either combatant", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 10 }), fc.nat(20), fc.nat(20), fc.boolean(),
    (damage, tempHp, unrelated, hidden) => {
      const board = state(2);
      const after = { currentHp: 10 - damage, tempHp: 0 };
      Object.assign(board.entityStates[0], after, { hidden });
      board.entityStates[1].tempHp = unrelated;
      const undo: CombatRestore = {
        direction: "before", advanceTurn: false,
        steps: [[{ scope: "entity", instanceId: 0, before: { currentHp: 10, tempHp }, after }]],
      };
      const original = structuredClone(board);
      const restored = restoreCombat(board, undo);
      expect(restored?.entityStates[0]).toMatchObject({ currentHp: 10, tempHp, hidden });
      expect(restored?.entityStates[1]).toEqual(board.entityStates[1]);
      expect(board).toEqual(original);
      expect(restored && restoreCombat(restored, { ...undo, direction: "after" })).toEqual(original);
    }));
});

test("Clearing an optional field checks its expected value and rejects a stale suffix atomically", () => {
  const board = state(1);
  const undo: CombatRestore = {
    direction: "before", advanceTurn: false,
    steps: [
      [{ scope: "entity", instanceId: 0, before: { currentHp: 9 }, after: { currentHp: 10 } }],
      [{ scope: "entity", instanceId: 0, before: {}, after: { exhaustion: 3 } }],
    ],
  };
  expect(restoreCombat(board, undo)).toBeNull();
  expect(board.entityStates[0].currentHp).toBe(10);
  board.entityStates[0].exhaustion = 3;
  const restored = restoreCombat(board, undo);
  expect(restored?.entityStates[0]).not.toHaveProperty("exhaustion");
  expect(restored && restoreCombat(restored, { ...undo, direction: "after" })).toEqual(board);
});

test("Removing and restoring a copy keeps the high-water mark and invalidates both old turns", () => {
  const board = { ...state(2), nextInstanceId: 7, turnGeneration: 12 };
  const undo: CombatRestore = {
    direction: "before", advanceTurn: true,
    steps: [[
      { scope: "board", before: { initiativeOrder: [0], nextInstanceId: 1 }, after: { initiativeOrder: [0, 1], nextInstanceId: 2 } },
      { scope: "entity", instanceId: 1, before: null, after: board.entityStates[1] },
    ]],
  };
  const restored = restoreCombat(board, undo);
  expect(restored).toMatchObject({ initiativeOrder: [0], nextInstanceId: 7, turnGeneration: 13 });
  expect(restored && restoreCombat(restored, { ...undo, direction: "after" })).toEqual({ ...board, turnGeneration: 14 });
});

test("Undoing and redoing a shared turn checks the group while keeping allocated group and copy numbers spent", () => {
  const before = normalize(state(2));
  const live = structuredClone(before);
  replayRosterChange(live, { type: "group", memberIds: [0, 1], rollerId: 0, name: "Guards" });
  const undo: CombatRestore = {
    direction: "before", advanceTurn: true, steps: [[
      { scope: "board", before: { roster: before.roster }, after: { roster: structuredClone(live.roster) } },
      { scope: "entity", instanceId: 1, before: { initiative: 19 }, after: { initiative: 20 } },
    ]],
  };
  live.roster.lastCopyNumber[100] = 9;
  const restored = restoreCombat(live, undo)!;
  expect(restored.roster).toEqual({ ...live.roster, groups: [], schedule: before.roster.schedule });
  expect(restored.turnGeneration).toBe(live.turnGeneration + 1);
  expect(restoreCombat(restored, { ...undo, direction: "after" })).toEqual({ ...live, turnGeneration: live.turnGeneration + 2 });
  live.roster.groups[0].rollerId = 1;
  expect(restoreCombat(live, undo)).toBeNull();
});
