import { expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import {
  addEntity, combatProfile, damage, encounterEntity, encounterRequest, encounterState, encounterUser, turnRequest,
} from "../../../../tests/fixtures/encounters.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";
import type { SqlExecutor } from "src/db.js";
import type { DnD5eRequestExecutor } from "./dnd5eRequestExecutor.js";
import type { NewAction } from "./history/actionRecord.js";

const gm = encounterUser();
const endCombat = { type: "endCombat", values: {} } satisfies DnD5eEncounterEvent;
const reset = { type: "resetEncounter", values: {} } satisfies DnD5eEncounterEvent;
const loadProfiles = async (ids: number[]) => ids.map((id) =>
  combatProfile(id, { role: id === 100 ? "pc" : id === 101 ? "creature" : "npc" }));

class HistoryEngine extends RecordingEncounterEngine {
  readonly actions: NewAction[] = [];
  failAppend = false;

  protected override async beforeRequest(transaction?: SqlExecutor, executor?: DnD5eRequestExecutor) {
    if (!executor) throw new Error("Missing request executor");
    executor.actionStore = {
      ensureRun: async encounterId => ({ encounterId, runId: "fight" }),
      resetRun: async encounterId => ({ encounterId, runId: "next" }),
      currentRun: async () => null,
      append: async (action, db) => {
        if (!transaction || db !== transaction) throw new Error("History needs the snapshot transaction");
        if (this.failAppend) throw new Error("History unavailable");
        this.actions.push(action);
      },
    };
  }
}

test("A rejected batch and failed append leave the hit retryable with its generated burial", async () => {
  const settings = resolveEncounterSettings({ automation: { zeroHpTransfer: "auto" } });
  const engine = new HistoryEngine(encounterState([encounterEntity(0, { tempHp: 2 }), encounterEntity(1)], { settings }));
  const before = engine.snapshot();
  const hit = damage(0, 14);
  const request = encounterRequest([hit]);
  await expect(engine.dispatch(encounterRequest([hit, damage(99, 2)]), gm)).rejects.toThrow("not found");
  engine.failAppend = true;
  await expect(engine.dispatch(request, gm)).rejects.toThrow("History unavailable");
  expect(engine.snapshot()).toEqual(before);
  expect(engine.snapshots).toEqual([]);
  expect(engine.combatEvents).toEqual([]);
  expect(engine.actions).toEqual([]);

  engine.failAppend = false;
  const operation = await engine.dispatch(request, gm);
  expect(await engine.dispatch(request, gm)).toEqual(operation);
  expect(engine.actions).toMatchObject([{
    ...operation, kind: "damage", version: 1, appliedEvents: [hit, { type: "moveToGrave", values: { targetId: 0 } }],
    writeKeys: expect.arrayContaining(["vitals:0", "grave:0", "initiativeOrder"]),
  }]);
  expect(engine.combatEvents).toMatchObject([{ operation_version: 1, temp_hp_absorbed: 2, effective_amount: 10 }]);
});

test("A reused request ID after FIFO eviction records a new operation even after a recent retry", async () => {
  const engine = new HistoryEngine();
  const request = encounterRequest([damage(0, 1)]);
  const first = await engine.dispatch(request, gm);
  const turn = () => engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  for (let i = 1; i < 500; i++) await turn();
  expect(await engine.dispatch(request, gm)).toEqual(first);
  await turn();
  const second = await engine.dispatch(request, gm);
  expect(second.operationId).not.toBe(first.operationId);
  expect(engine.actions.filter(action => action.causedByRequestId === request.requestId)).toMatchObject([
    { ...first, version: 1 }, { ...second, version: 502 },
  ]);
});

test("Adding a PC uses its saved HP and starts with fresh encounter flags.", async () => {
  const engine = new RecordingEncounterEngine(
    encounterState([], { id: 13, phase: "setup" }),
    async (ids) => ids.map(id => combatProfile(id, { role: "pc", hp: 18, currentHp: 0 })),
  );
  const added = await engine.dispatch(encounterRequest([addEntity(100)], { encounterId: 13 }), gm);
  expect(added.appliedEvents).toEqual([{
    type: "addEntity", values: { templateId: 100, name: "Template 100", hp: 18, currentHp: 0 },
  }]);
  expect(engine.snapshot().entityStates).toMatchObject([{
    templateId: 100, maxHp: 18, currentHp: 0, tempHp: 0, deathSaveSuccesses: 0, deathSaveFailures: 0,
    isConcentrating: false, reactionUsed: false, conditions: [], inGrave: false, initiative: 0,
  }]);
});

test("A failed combat log insert rolls back snapshot and membership and allows exactly one retry.", async () => {
  const engine = new RecordingEncounterEngine();
  const before = engine.snapshot();
  const request = encounterRequest([addEntity(102), damage(2, 4)]);
  const failure = new Error("Combat log unavailable");
  engine.combatEventSaveError = failure;

  await expect(engine.dispatch(request, gm)).rejects.toBe(failure);
  expect(engine.snapshot()).toEqual(before);
  expect(engine.snapshots).toEqual([]);
  expect(engine.memberships).toEqual([]);
  expect(engine.combatEvents).toEqual([]);
  expect(engine.transactions).toEqual(["rolledBack"]);

  engine.combatEventSaveError = undefined;
  const operation = await engine.dispatch(request, gm);
  expect(await engine.dispatch(request, gm)).toEqual(operation);
  expect(engine.snapshot().entityStates[2]).toMatchObject({ currentHp: 6 });
  expect(engine.snapshots).toEqual([engine.snapshot()]);
  expect(engine.combatEvents).toMatchObject([{ operation_version: operation.version, target_instance_id: 2, effective_amount: 4 }]);
});

test("A batch records only running steps and retains zero-HP transitions from direct edits.", async () => {
  const engine = new RecordingEncounterEngine(encounterState(undefined, { phase: "setup" }), loadProfiles);

  const steps: DnD5eEncounterEvent[] = [
    damage(0, 2),
    { type: "startCombat", values: {} },
    { type: "setCurrentHp", values: { targetId: 0, hp: 0 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 2 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 3 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 4 } },
    endCombat,
  ];
  const before = engine.snapshot();
  await expect(engine.dispatch(encounterRequest([...steps, damage(0, 2)]), gm)).rejects.toThrow("Combat has ended");
  expect(engine.snapshot()).toEqual(before);
  expect(engine.snapshots).toEqual([]);
  expect(engine.combatEvents).toEqual([]);

  await engine.dispatch(encounterRequest(steps), gm);
  expect(engine.snapshot()).toMatchObject({ phase: "ended", version: 1, entityStates: [{ currentHp: 4 }, {}] });
  expect(engine.combatEvents.map(row => [row.event_type, row.death_save_outcome])).toEqual([
    ["downed", null], ["death_save", "success"], ["death_save", "failure"], ["death_save", "failure"],
    ["death_save", "failure"], ["killed", null], ["revived", null],
  ]);
  expect(engine.combatEvents.every(row => row.round_num === 1 && row.operation_version === 1 && row.source_kind === "unknown")).toBe(true);
  await engine.dispatch(encounterRequest([reset]), gm);
  expect(engine.combatEvents).toEqual([]);
});

test("A GM can still restore and grant temp HP to a snapshot member whose profile is gone.", async () => {
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0, { currentHp: 0, inGrave: true }), encounterEntity(1),
  ]), async ids => ids.filter(id => id === 101).map(id => combatProfile(id)));

  await engine.dispatch(encounterRequest([
    { type: "restoreFromGrave", values: { targetId: 0, hp: 2 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 3 } },
    damage(1, 2),
  ], { baseVersion: 0 }), gm);

  expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 2, tempHp: 3, inGrave: false });
  expect(engine.combatEvents).toMatchObject([{ target_instance_id: 1, event_type: "damage", effective_amount: 2 }]);
});

test("Handing back a cleric before a heal is processed removes credit but still heals the target.", async () => {
  const player = encounterUser(false);
  const otherPlayerId = 3;
  let clericControllers = [player.id, otherPlayerId];
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0, { currentHp: 2 }), encounterEntity(1),
  ]), async ids => ids.map(id => combatProfile(id, {
    role: "pc", controllerUserIds: id === 101 ? clericControllers : [player.id],
  })));
  const source = { kind: "combatant", instanceId: 1 } as const;
  await engine.dispatch(encounterRequest([{ type: "heal", values: { targetId: 0, amount: 2, source } }]), player);

  const pending = encounterRequest([{ type: "heal", values: { targetId: 0, amount: 6, source } }]);
  clericControllers = [otherPlayerId];
  await engine.dispatch(pending, player);

  expect(engine.snapshot().entityStates[0].currentHp).toBe(10);
  expect(engine.combatEvents).toMatchObject([
    { source_kind: "combatant", source_instance_id: 1, source_entity_id: 101, effective_amount: 2 },
    {
      source_kind: "unknown", source_instance_id: null, source_entity_id: null, source_name: null, source_role: null,
      recorded_by_user_id: player.id, event_type: "heal", effective_amount: 6,
    },
  ]);
});

test("Player credit stops at automatic burial within a batch and GM credit can still name a hidden source.", async () => {
  const player = encounterUser(false);
  const settings = resolveEncounterSettings({ automation: { zeroHpTransfer: "auto" } });
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0), encounterEntity(1), encounterEntity(2, { hidden: true }),
  ], { settings }), async ids => ids.map(id => combatProfile(id, {
    role: id === 100 ? "pc" : "creature", controllerUserIds: [player.id],
  })));
  const source = { kind: "combatant", instanceId: 1 } as const;
  const hidden = { kind: "combatant", instanceId: 2 } as const;
  await engine.dispatch(encounterRequest([
    { type: "damage", values: { targetId: 1, amount: 10, source } },
    { type: "damage", values: { targetId: 0, amount: 2, source } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 3, source: hidden } },
  ]), player);
  expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 8, tempHp: 3 });
  await engine.dispatch(encounterRequest([
    { type: "damage", values: { targetId: 0, amount: 1, source: hidden } },
  ]), gm);

  expect(engine.combatEvents).toMatchObject([
    { event_type: "damage", source_instance_id: 1 },
    { event_type: "damage", source_kind: "unknown", effective_amount: 2 },
    { event_type: "temp_hp", source_kind: "unknown", effective_amount: 3 },
    { event_type: "damage", source_instance_id: 2 },
  ]);
});

test("A stale source instance or profile leaves damage intact with unknown attribution.", async () => {
  const engine = new RecordingEncounterEngine(encounterState(), async ids =>
    ids.filter(id => id === 100).map(id => combatProfile(id)));

  for (const instanceId of [1, 99]) {
    await engine.dispatch(encounterRequest([{
      type: "damage",
      values: { targetId: 0, amount: 2, source: { kind: "combatant", instanceId } },
    }]), gm);
  }

  expect(engine.snapshot().entityStates[0].currentHp).toBe(6);
  expect(engine.combatEvents).toMatchObject([
    { source_kind: "unknown", source_entity_id: null, source_name: null, effective_amount: 2 },
    { source_kind: "unknown", source_entity_id: null, source_name: null, effective_amount: 2 },
  ]);
});

test("Whole HP actions preserve fractional legacy snapshot HP and record a balanced integer breakdown.", async () => {
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0, { currentHp: 2, maxHp: 4.5, tempHp: 0.5 }),
  ]));

  await engine.dispatch(encounterRequest([damage(0, 1)]), gm);

  expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 1.5, maxHp: 4.5, tempHp: 0 });
  expect(engine.combatEvents).toMatchObject([{
    raw_amount: 1, effective_amount: 0, temp_hp_absorbed: 1, overkill_amount: 0,
  }]);
});
