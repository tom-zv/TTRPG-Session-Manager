import { expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import {
  addEntity, combatProfile, damage, encounterEntity, encounterRequest, encounterState, encounterUser,
} from "../../../../tests/fixtures/encounters.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";

const gm = encounterUser();
const endCombat = { type: "endCombat", values: {} } satisfies DnD5eEncounterEvent;
const reset = { type: "resetEncounter", values: {} } satisfies DnD5eEncounterEvent;
const loadProfiles = async (ids: number[]) => ids.map((id) =>
  combatProfile(id, { role: id === 100 ? "pc" : id === 101 ? "creature" : "npc" }));

test("Ending combat offers only PC maximum and current HP for write-back, and a later encounter adds that PC with those values and clean combat fields.", async () => {
  const pc = encounterEntity(0, {
    maxHp: 18, currentHp: 0, tempHp: 5, deathSaveSuccesses: 1, deathSaveFailures: 2,
    isConcentrating: true, reactionUsed: true, conditions: [{ name: "poisoned", duration: 2, startedOnRound: 1 }],
  });
  const first = new RecordingEncounterEngine(
    encounterState([pc, encounterEntity(1, { currentHp: 4 }), encounterEntity(2, { currentHp: 6 })]),
    loadProfiles,
  );

  expect((await first.dispatch(encounterRequest([endCombat]), gm)).appliedEvents).toEqual([endCombat]);
  expect(first.snapshot()).toMatchObject({ phase: "ended", entityStates: [pc, { currentHp: 4 }, { currentHp: 6 }] });
  expect(first.carriedHp).toEqual([[{ templateId: 100, maxHp: 18, currentHp: 0 }]]);

  const next = new RecordingEncounterEngine(encounterState([], { id: 13, phase: "setup" }), async (ids) =>
    first.carriedHp.flat().filter(({ templateId }) => ids.includes(templateId)).map(({ templateId, maxHp, currentHp }) =>
      combatProfile(templateId, { role: "pc", hp: maxHp, currentHp })));
  const added = await next.dispatch(encounterRequest([addEntity(100)], { encounterId: 13 }), gm);

  expect(added.appliedEvents).toEqual([{
    type: "addEntity", values: { templateId: 100, name: "Template 100", hp: 18, currentHp: 0 },
  }]);
  expect(next.snapshot().entityStates).toMatchObject([{
    templateId: 100, maxHp: 18, currentHp: 0, tempHp: 0, deathSaveSuccesses: 0, deathSaveFailures: 0,
    isConcentrating: false, reactionUsed: false, conditions: [], inGrave: false, initiative: 0,
  }]);
});

test("Resetting combat and editing an already ended encounter never carry HP back to templates.", async () => {
  const pc = encounterEntity(0, { currentHp: 6 });
  const running = new RecordingEncounterEngine(encounterState([pc]), loadProfiles);
  expect((await running.dispatch(encounterRequest([reset]), gm)).appliedEvents).toEqual([reset]);
  expect(running.snapshot()).toMatchObject({ phase: "setup", entityStates: [{ currentHp: 10 }] });
  expect(running.carriedHp).toEqual([]);

  const ended = new RecordingEncounterEngine(encounterState([pc], { phase: "ended" }), loadProfiles);
  const hit = damage(0, 2);
  expect((await ended.dispatch(encounterRequest([hit]), gm)).appliedEvents).toEqual([hit]);
  expect(ended.snapshot()).toMatchObject({ phase: "ended", entityStates: [{ currentHp: 4 }] });
  expect(ended.carriedHp).toEqual([]);

  expect((await ended.dispatch(encounterRequest([reset]), gm)).appliedEvents).toEqual([reset]);
  expect(ended.snapshot()).toMatchObject({ phase: "setup", entityStates: [{ currentHp: 10 }] });
  expect(ended.carriedHp).toEqual([]);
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

  await engine.dispatch(encounterRequest([
    damage(0, 2),
    { type: "startCombat", values: {} },
    { type: "setCurrentHp", values: { targetId: 0, hp: 0 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 2 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 3 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 4 } },
    endCombat,
    damage(0, 2),
  ]), gm);

  expect(engine.snapshot().entityStates[0].currentHp).toBe(2);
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
  ]), gm);

  expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 2, tempHp: 3, inGrave: false });
  expect(engine.combatEvents).toMatchObject([{ target_instance_id: 1, event_type: "damage", effective_amount: 2 }]);
});

test("A stale source instance or profile leaves damage intact with unknown attribution.", async () => {
  const engine = new RecordingEncounterEngine(encounterState(), async ids =>
    ids.filter(id => id === 100).map(id => combatProfile(id)));

  await engine.dispatch(encounterRequest([1, 99].map(instanceId => ({
    type: "damage",
    values: { targetId: 0, amount: 2, source: { kind: "combatant", instanceId } },
  }))), gm);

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

test.todo("02-F004: Ending combat still attempts PC HP write-back when the status mirror fails");
