import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { replayRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { add, bury, damage, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { LiveOperationQueue } from "../LiveOperationQueue.js";
import { DnD5eLocalStateManager } from "./DnD5eLocalStateManager.js";

test("Cache replay includes earlier events in a batch and a stale schedule rejects the whole restore", () => {
  const query = new QueryClient();
  const cache = new DnD5eLocalStateManager(query);
  const board = normalize(state(3));
  replayRosterChange(board, { type: "group", memberIds: [0, 1], name: "Pair", rollerId: 0 });
  const key = ENCOUNTER_KEYS.state(board.id);
  query.setQueryData(key, { encounterState: structuredClone(board) });
  const events: DnD5eEncounterEvent[] = [
    damage(0), bury(0), { type: "setInitiative", values: { targetId: 1, initiative: 0 } },
    { type: "setHidden", values: { targetId: 1, hidden: true } }, add(), { type: "nextTurn", values: {} },
  ];
  cache.applyOperation(board.id, events, 1);
  for (const event of events) DnD5eEventProcessor.applyEvent(board, event);
  board.version = 1;
  expect(query.getQueryData(key)).toEqual({ encounterState: board });

  const stale = structuredClone(board.roster);
  stale.schedule.remaining.push("actor:0");
  const restore: DnD5eEncounterEvent = { type: "restoreCombat", values: {
    advanceTurn: true, direction: "before", steps: [[
      { scope: "entity", instanceId: 0, before: { currentHp: 10 }, after: { currentHp: 0 } },
      { scope: "board", before: { roster: board.roster }, after: { roster: stale } },
    ]],
  } };
  expect(() => cache.applyOperation(board.id, [restore], 2)).toThrow();
  expect(query.getQueryData(key)).toEqual({ encounterState: board });
  cache.applyOperation(board.id, [{ type: "restoreFromGrave", values: { targetId: 0, hp: 5 } }, damage(0, 2)], 2);
  expect(query.getQueryData(key)).toMatchObject({ encounterState: {
    version: 2, entityStates: expect.arrayContaining([expect.objectContaining({ instanceId: 0, currentHp: 3, inGrave: false })]),
  } });
  query.clear();
});

test("A fully prevented hit advances only the version, so the next hit follows without a gap", () => {
  const query = new QueryClient();
  const cache = new DnD5eLocalStateManager(query);
  const board = normalize(state(2));
  const key = ENCOUNTER_KEYS.state(board.id);
  query.setQueryData(key, { encounterState: board });
  const queue = new LiveOperationQueue<DnD5eEncounterEvent>({
    getVersion: () => query.getQueryData<{ encounterState: typeof board }>(key)?.encounterState.version,
    isReady: () => true,
    apply: operation => cache.applyOperation(board.id, operation.appliedEvents, operation.version),
    resync: () => Promise.reject(new Error("Unexpected resync")),
    onError: error => { throw error; },
  });
  const operation = { encounterId: board.id, operationId: "", createdAt: "" };
  // The later hit arrives first and waits for the empty operation.
  queue.receive({ ...operation, version: 2, appliedEvents: [damage(0, 3)] });
  expect(query.getQueryData(key)).toEqual({ encounterState: board });
  queue.receive({ ...operation, version: 1, appliedEvents: [] });
  const [first, second] = board.entityStates;
  expect(query.getQueryData(key)).toEqual({ encounterState: { ...board, version: 2, entityStates: [{ ...first, currentHp: 7 }, second] } });
  queue.dispose();
  query.clear();
});

test("An advance between hits preserves both writes in one operation", () => {
  const query = new QueryClient();
  const cache = new DnD5eLocalStateManager(query);
  const board = normalize(state(2));
  const key = ENCOUNTER_KEYS.state(board.id);
  query.setQueryData(key, { encounterState: board });
  cache.applyOperation(board.id, [damage(0, 1)], 1);
  cache.applyOperation(board.id, [damage(0, 1), { type: "nextTurn", values: {} }, damage(1, 3)], 2);
  expect(query.getQueryData(key)).toMatchObject({ encounterState: {
    currentTurn: 1, entityStates: [{ currentHp: 8 }, { currentHp: 7 }],
  } });
  query.clear();
});

test("A roster transition uses the current draft and leaves later edits replayable", () => {
  const query = new QueryClient();
  const cache = new DnD5eLocalStateManager(query);
  const board = normalize(state(3));
  const key = ENCOUNTER_KEYS.state(board.id);
  query.setQueryData(key, { encounterState: board });
  cache.applyOperation(board.id, [
    damage(0, 2),
    { type: "rosterChange", values: { type: "group", memberIds: [0, 2], name: "Pair", rollerId: 0 } },
    { type: "rosterChange", values: { type: "park", memberIds: [2] } },
    damage(1, 3),
  ], 1);
  expect(query.getQueryData(key)).toMatchObject({ encounterState: {
    version: 1, initiativeOrder: [0, 1],
    entityStates: [{ currentHp: 8 }, { currentHp: 7 }, { inReserve: true }],
  } });
  expect(() => cache.applyOperation(board.id, [
    damage(0, 2), { type: "roster", values: { expectedVersion: 1, command: { type: "park", memberIds: [0] } } },
  ], 2)).toThrow();
  expect(query.getQueryData(key)).toMatchObject({ encounterState: { version: 1 } });
  query.clear();
});

test("A graph-only effect survives a later same-operation hit and carry seed in the cache", () => {
  const query = new QueryClient();
  const cache = new DnD5eLocalStateManager(query);
  const stored = state(2);
  stored.entityStates[1].conditions = [{ name: "Fog", startedOnRound: 1, duration: 3 }];
  const board = normalize(stored);
  const key = ENCOUNTER_KEYS.state(board.id);
  query.setQueryData(key, { encounterState: board });
  const change: DnD5eEncounterEvent = { type: "effectChange", values: {
    kind: "manual", nextId: 4, affectedIds: [0], references: [],
    keys: { applications: [2], fallenProne: [], pending: [], manualConcentration: [], legacy: [] },
    resolved: { fallenProne: [], pending: [], manualConcentration: [], legacy: [], applications: [{
      id: 2, revision: 1, source: "manual", recipients: [{ id: 3, instanceId: 0, overrides: {} }], clock: null,
      snapshot: { name: "Ward", duration: { kind: "manual" }, saves: [], sources: [], conditions: [],
        implications: [], suppress: [], concentration: false },
    }] },
  } };
  cache.applyOperation(board.id, [change], 1);
  cache.applyOperation(board.id, [damage(1, 2), { type: "seedPcVitals", values: {
    targetId: 0, carryRevision: 3, vitals: { maxHp: 10, currentHp: 8, tempHp: 0, exhaustion: 1, conditions: [] },
  } }, damage(0, 3)], 2);
  expect(query.getQueryData(key)).toMatchObject({ encounterState: {
    effects: { nextId: 4, applications: [{ id: 2, snapshot: { name: "Ward" } }] },
    entityStates: [{ currentHp: 5, exhaustion: 1 }, { currentHp: 8, conditions: [{ name: "Fog", startedOnRound: 1 }] }],
  } });
  expect(board.entityStates[0].currentHp).toBe(10);
  expect(board.effects?.applications).toEqual([]);
  query.clear();
});
