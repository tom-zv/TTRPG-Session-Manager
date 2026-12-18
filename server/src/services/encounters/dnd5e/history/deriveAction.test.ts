import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { replayRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { combatProfile, damage, encounterEntity, encounterState, removeEntity } from "../../../../../tests/fixtures/encounters.js";
import { deriveAction } from "./deriveAction.js";

function record(events: DnD5eEncounterEvent[], isGm = true,
  state = normalize(encounterState([encounterEntity(0), encounterEntity(1, { displayName: "Private label" })]))) {
  return deriveAction(state, {
    encounterId: state.id, version: 1, operationId: crypto.randomUUID(), createdAt: new Date().toISOString(),
    appliedEvents: events,
  }, {
    campaignId: 1, recordedBy: { userId: 7, isGm },
    profilesByTemplateId: new Map([
      [100, combatProfile(100)], [101, combatProfile(101, { name: "Scout", role: "pc", controllerUserIds: [7] })],
    ]),
  });
}

test("A capped heal still depends on its target, but an unrelated hit can be reversed independently", () => {
  const { action, combatEvents } = record([{ type: "heal", values: { targetId: 0, amount: 3 } }]);
  expect(action.changes).toEqual([]);
  expect(combatEvents).toMatchObject([{ effectiveAmount: 0, overkillAmount: 3 }]);
  expect(action.readKeys).toContain("vitals:0");
  const other = record([damage(1, 2)]).action;
  expect(other.changes).toEqual([{ scope: "entity", instanceId: 1, before: { currentHp: 10 }, after: { currentHp: 8 } }]);
  expect(other.writeKeys.some(key => action.readKeys.includes(key) || action.writeKeys.includes(key))).toBe(false);
});

test("A player hit retains the in-play authorizing PC even without combat credit", () => {
  const { action } = record([damage(0, 2)], false);
  expect(action).toMatchObject({ source: "player", actorUserId: 7 });
  expect(action.readKeys).toEqual(expect.arrayContaining(["hidden:1", "grave:1", "entity:1", "settings:automation"]));
  expect(action.participants).toContainEqual({ instanceId: 1, templateId: 101, publicName: "Scout", role: "pc", hidden: false });
});

test("A hidden source remains protected after reveal and removal in the same batch", () => {
  const { action } = record([
    { type: "setHidden", values: { targetId: 1, hidden: true } },
    { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "hidden" } } } },
    { type: "damage", values: { targetId: 0, amount: 1, source: { kind: "combatant", instanceId: 1 } } },
    { type: "setHidden", values: { targetId: 1, hidden: false } },
    { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } },
    removeEntity(1),
  ]);
  expect(action.participants).toContainEqual({ instanceId: 1, templateId: 101, publicName: "Scout", role: "pc", hidden: true });
  expect(action.visibility.monsterHp).toBe("hidden");
  expect(action.changes).toContainEqual({
    scope: "entity", instanceId: 1, before: expect.objectContaining(encounterEntity(1, { displayName: "Private label" })), after: null, index: 1,
  });
});

test("A turn and a timed condition depend on the correct clock even across a round boundary", () => {
  const next = { type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent;
  const { action } = record([next, next, {
    type: "setConditions", values: { targetId: 0, conditions: [{ name: "Slowed", duration: 1, startedOnRound: null }] },
  }]);
  expect(action.readKeys).toEqual(expect.arrayContaining(["turn", "initiativeOrder"]));
  expect(action.writeKeys).toEqual(expect.arrayContaining(["turn", "conditions:0"]));
  expect(action.changes).toMatchObject([
    { scope: "board", before: { currentRound: 1 }, after: { currentRound: 2 } },
    { scope: "effects", after: { legacy: [{ instanceId: 0, condition: { startedOnRound: 2 } }] } },
  ]);
});

test("A turn journals the unplayed slots but leaves the generation to the guard", () => {
  const { action } = record([{ type: "nextTurn", values: {} }]);
  expect(action.readKeys).toContain("settings:automation");
  const board = action.changes.find(change => change.scope === "board")!;
  expect(board.before).toMatchObject({ roster: { schedule: { remaining: ["actor:1"] } } });
  expect(board.after).toMatchObject({ roster: { schedule: { remaining: [] } } });
  expect(board.before).not.toHaveProperty("turnGeneration");
  expect(board.after).not.toHaveProperty("turnGeneration");
});

test("Starting, leaving and ending a shared turn retain the hidden member alongside the leader", () => {
  for (const type of ["startCombat", "nextTurn", "endCombat"] as const) {
    const state = normalize(encounterState([
      encounterEntity(0), encounterEntity(1, { hidden: true }), encounterEntity(2),
    ], { phase: type === "startCombat" ? "setup" : "running" }));
    replayRosterChange(state, { type: "group", memberIds: [0, 1], name: "Pair", rollerId: 0 });
    const { action } = record([{ type, values: {} }], true, state);
    expect(action.participants).toContainEqual(expect.objectContaining({ instanceId: 1, hidden: true }));
    expect(action.readKeys).toEqual(expect.arrayContaining(["hidden:0", "hidden:1", "entity:1", "grave:1"]));
  }
});

test("leaving play without an effect delta still depends on automation, a label edit does not", () => {
  expect(record([{ type: "rosterChange", values: { type: "park", memberIds: [0] } }]).action.readKeys)
    .toContain("settings:automation");
  expect(record([{ type: "rosterChange", values: { type: "edit", instanceId: 0, displayName: "Wolf" } }]).action.readKeys)
    .not.toContain("settings:automation");
});

test("A parked attacker earns no GM damage credit but the history retains the placement read", () => {
  const board = normalize(encounterState([encounterEntity(0), encounterEntity(1, { inReserve: true })]));
  const { action, combatEvents } = record([
    { type: "damage", values: { targetId: 0, amount: 2, source: { kind: "combatant", instanceId: 1 } } },
  ], true, board);
  expect(combatEvents).toMatchObject([{ effectiveAmount: 2, sourceKind: "unknown", sourceInstanceId: null }]);
  expect(action.readKeys).toContain("reserve:1");
  expect(action.participants).toContainEqual(expect.objectContaining({ instanceId: 1, hidden: true }));
});

test("undo restores automatic numbering even when the explicit name had identical text", () => {
  const board = normalize(encounterState([encounterEntity(0, { displayName: undefined, privateLabel: "Lookout" })]));
  replayRosterChange(board, { type: "add", member: encounterEntity(1, { templateId: 100, displayName: undefined }), name: "Scout", partyMember: false });
  const edit = { type: "edit", instanceId: 0, displayName: "Scout 1" } as const;
  const { action } = record([{ type: "rosterChange", values: edit }], true, board);
  replayRosterChange(board, edit);
  expect(board.entityStates[0].displayNameSource).toBe("explicit");
  expect(action.writeKeys).toContain("entity:0");
  const restored = restoreCombat(board, { direction: "before", advanceTurn: false, steps: [action.changes] });
  expect(restored?.entityStates[0]).toMatchObject({
    displayName: "Scout 1", displayNameSource: "automatic", copyNumber: 1, privateLabel: "Lookout",
  });
  expect(restored?.entityStates[1]).toMatchObject({ displayNameSource: "automatic", copyNumber: 2 });
});
