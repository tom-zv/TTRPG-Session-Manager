import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { replayRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { combatProfile, damage, encounterEntity, encounterState, removeEntity } from "../../../../../tests/fixtures/encounters.js";
import { prepareDamageRequest } from "../damageRequest.js";
import { deriveAction } from "./deriveAction.js";

function record(events: DnD5eEncounterEvent[], isGm = true,
  state = normalize(encounterState([encounterEntity(0), encounterEntity(1, { displayName: "Old Merchant" })])),
  reviewed?: NonNullable<ReturnType<typeof prepareDamageRequest>>) {
  return deriveAction(state, {
    encounterId: state.id, version: 1, operationId: crypto.randomUUID(), createdAt: new Date().toISOString(),
    appliedEvents: events,
  }, {
    campaignId: 1, recordedBy: { userId: 7, isGm },
    profilesByTemplateId: new Map([
      [100, combatProfile(100)], [101, combatProfile(101, { name: "Scout", role: "pc", controllerUserIds: [7] })],
    ]),
    ...(reviewed && { damage: reviewed }),
  });
}

function prepare(command: DamageRequest) {
  const current: Omit<DamagePreview, "version"> = {
    encounterId: command.encounterId, runId: command.runId, source: command.source,
    recipients: command.recipients.map(({ recipient, facts }) => ({ recipient, facts })),
  };
  const prepared = prepareDamageRequest(command, current);
  if (!prepared) throw new Error("Refused");
  return prepared;
}
const member = (instanceId: number, templateId = 100 + instanceId) => ({ instanceId, templateId });
const known = (instanceId: number, defenses: { damageType: string; kind: "immunity" }[] = []) =>
  ({ recipient: member(instanceId), facts: { targetId: instanceId, status: "known" as const, defenses } });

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
  expect(action.participants).toContainEqual({ instanceId: 1, templateId: 101, publicName: "Old Merchant", role: "pc", hidden: false,
    identity: { name: "Old Merchant", disguised: false, art: { kind: "template" } } });
});

test("An action names the turn it was taken in, and an advance names the turn it ended", () => {
  const running = normalize(encounterState([encounterEntity(0), encounterEntity(1)], { phase: "setup" }));
  DnD5eEventProcessor.applyEvent(running, { type: "startCombat", values: {} });
  const { occurrence } = running.roster!.schedule;
  expect(record([damage(1, 2)], true, running).action.occurrence).toEqual({ id: occurrence!.id, slotId: "actor:0" });
  expect(record([{ type: "nextTurn", values: {} }], true, running).action.occurrence).toEqual({ id: occurrence!.id, slotId: "actor:0" });
  // A turn already under way when occurrences were introduced has no ID to record.
  const legacy = { ...running, roster: { ...running.roster!, schedule: { ...running.roster!.schedule, occurrence: undefined } } };
  expect(record([damage(1, 2)], true, legacy).action).not.toHaveProperty("occurrence");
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
  expect(action.participants).toContainEqual({ instanceId: 1, templateId: 101, publicName: "Old Merchant", role: "pc", hidden: true,
    identity: { name: "Old Merchant", disguised: false, art: { kind: "template" } } });
  expect(action.visibility.monsterHp).toBe("hidden");
  expect(action.changes).toContainEqual({
    scope: "entity", instanceId: 1, before: expect.objectContaining(encounterEntity(1, { displayName: "Old Merchant" })), after: null, index: 1,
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
    { scope: "entity", instanceId: 0, before: { lastStart: 0 }, after: { lastStart: 2 } },
    { scope: "entity", instanceId: 1, before: { lastStart: 0 }, after: { lastStart: 1 } },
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

test("An action records the public names its players saw, without counting a hidden copy or a private label", () => {
  const board = normalize(encounterState([
    encounterEntity(0, { displayName: undefined }), encounterEntity(1, { templateId: 100, displayName: undefined, hidden: true }),
    encounterEntity(2, { templateId: 100, displayName: undefined }),
  ]));
  for (const row of board.entityStates) {
    Object.assign(row, { displayName: `Template 100 ${row.instanceId + 1}`, displayNameSource: "automatic", privateLabel: "Spy" });
  }
  const names = (events: DnD5eEncounterEvent[]) =>
    record(events, true, board).action.participants.map(({ instanceId, publicName }) => [instanceId, publicName]);
  expect(names([damage(0, 1), damage(2, 1)])).toEqual([[0, "Template 100 1"], [2, "Template 100 2"]]);
  // Both leave in one operation, so the board never showed the survivor alone.
  expect(names([removeEntity(0), removeEntity(2)])).toEqual([[0, "Template 100 1"], [2, "Template 100 2"]]);
});

test("Only a step that stops or buries a creature reads what its effects would have released", () => {
  const released = (event: DnD5eEncounterEvent) =>
    record([event]).action.readKeys.filter(key => key.startsWith("linkEdit:release:") || key.startsWith("linkEdit:anchor:"));
  const condition = (name: string) => ({ type: "setConditions" as const, values: { targetId: 1,
    conditions: [{ name, duration: null, startedOnRound: null }] } });
  expect(released(damage(1, 9))).toEqual([]);
  expect(released(condition("Prone"))).toEqual([]);
  expect(released(damage(1, 10))).toEqual(["linkEdit:release:sourceIncapacitated:1"]);
  expect(released(condition("Stunned"))).toEqual(["linkEdit:release:sourceIncapacitated:1"]);
  expect(released({ type: "moveToGrave", values: { targetId: 1 } })).toEqual(["linkEdit:release:sourceDead:1", "linkEdit:anchor:1"]);
});

test("A turn reads a dead member's boundary only where its position is passed", () => {
  const board = normalize(encounterState([encounterEntity(0), encounterEntity(1), encounterEntity(2), encounterEntity(3)]));
  replayRosterChange(board, { type: "bury", instanceId: 2 });
  const next = { type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent;
  const passes = (turns: number) => record(Array.from({ length: turns }, () => next), true, board)
    .action.readKeys.includes("linkEdit:anchor:2");
  expect([1, 2].map(passes)).toEqual([false, true]);
});

test("A reviewed hit keeps its prevented hidden recipient and hidden source, and only positive amounts reach HP", () => {
  const state = normalize(encounterState([
    encounterEntity(0), encounterEntity(1), encounterEntity(2, { hidden: true }), encounterEntity(3, { inReserve: true }),
    encounterEntity(4),
  ]));
  const command = {
    encounterId: 12, runId: null, source: member(3), actionSource: { kind: "combatant", instanceId: 3 },
    mode: "resolved", expression: "5 + 9", amount: 14,
    recipients: [
      { ...known(1), share: "half" },
      { recipient: member(0), facts: { targetId: 0, status: "settled" }, share: "half", expression: "3 * 2", settledAmount: 6 },
      { ...known(2), share: "zero" },
    ],
  } satisfies DamageRequest;
  const prepared = prepare(command);
  const events = prepared.hits.map(hit => damage(hit.targetId, hit.amount));
  const { action, combatEvents } = record(events, true, state, prepared);
  expect(action.reviewedDamage).toStrictEqual({ command, outcomes: [
    { targetId: 1, status: "damage", amount: 7 }, { targetId: 0, status: "damage", amount: 6 }, { targetId: 2, status: "zero" },
  ] });
  expect(action.participants.map(row => [row.instanceId, row.hidden])).toEqual([[1, false], [0, false], [2, true], [3, true]]);
  expect(action.readKeys).toEqual(expect.arrayContaining(["hidden:2", "entity:2", "reserve:3", "vitals:1", "vitals:0"]));
  // The prevented recipient's HP was never read, so a later heal on it cannot block this hit's undo.
  expect(action.readKeys).not.toContain("vitals:2");
  expect(combatEvents.map(event => [event.targetInstanceId, event.rawAmount])).toEqual([[1, 7], [0, 6]]);
  expect(action.changes).toEqual([
    { scope: "entity", instanceId: 0, before: { currentHp: 10 }, after: { currentHp: 4 } },
    { scope: "entity", instanceId: 1, before: { currentHp: 10 }, after: { currentHp: 3 } },
  ]);
  const amountOnly = record(events, true, state).action;
  expect(amountOnly).not.toHaveProperty("reviewedDamage");
  expect(amountOnly.participants.map(row => row.instanceId)).toEqual([1, 0]);
});

test("A player's fully prevented hit is one damage action with its authorizing PC but no HP change or statistics", () => {
  const command = {
    encounterId: 12, runId: null, source: null, actionSource: { kind: "unknown" }, mode: "rolled", expression: "8",
    portions: [{ amount: 8, damageType: "fire" }],
    recipients: [{ ...known(0, [{ damageType: "fire", kind: "immunity" }]), share: "full" }],
  } satisfies DamageRequest;
  const prepared = prepare(command);
  expect(prepared.hits).toEqual([]);
  const { action, combatEvents } = record([], false, undefined, prepared);
  expect(action).toMatchObject({
    kind: "damage", source: "player", appliedEvents: [], changes: [], writeKeys: [],
    reviewedDamage: { command, outcomes: [{ targetId: 0, status: "zero" }] },
  });
  expect(action.participants.map(row => row.instanceId)).toEqual([0, 1]);
  expect(action.readKeys).toEqual(expect.arrayContaining(["hidden:0", "hidden:1", "grave:1"]));
  expect(combatEvents).toEqual([]);
});

test("An action keeps the identity its participants had before it", () => {
  const board = normalize(encounterState([encounterEntity(0, { displayName: undefined }),
    encounterEntity(1, { displayName: "Lurker", hidden: true })]));
  const disguise: DnD5eEncounterEvent = { type: "rosterChange", values: { type: "identity", instanceId: 0,
    displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: "chest" } } };
  const chest = { name: "Chest", disguised: true, art: { kind: "icon", icon: "chest" } };
  const named = record([disguise], true, board).action;
  expect(named.participants).toMatchObject([{ instanceId: 0, identity: { name: "Template 100", disguised: false } }]);
  expect(named.writeKeys).toContain("entity:0");
  if (disguise.type === "rosterChange") replayRosterChange(board, disguise.values);
  expect(record([damage(0, 1)], true, board).action.participants).toMatchObject([{ publicName: "Chest", identity: chest }]);
});
