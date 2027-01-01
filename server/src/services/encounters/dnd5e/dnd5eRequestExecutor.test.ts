import { reactionMark, reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test } from "vitest";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { SqlExecutor } from "src/db.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import {
  addEntity, buried, combatProfile, damage, encounterEntity, encounterRequest, encounterState, encounterUser, removeEntity, turnRequest,
} from "../../../../tests/fixtures/encounters.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";
import { EncounterAuthorizationError } from "../EncounterAuthorizationError.js";
import { DnD5eRequestExecutor } from "./dnd5eRequestExecutor.js";

const gm = encounterUser();
const player = encounterUser(false);
const otherPlayer = { ...encounterUser(false), id: 3 };
const auto = resolveEncounterSettings({ automation: { zeroHpTransfer: "auto" } });

const startCombat = { type: "startCombat", values: {} } satisfies DnD5eEncounterEvent;
const endCombat = { type: "endCombat", values: {} } satisfies DnD5eEncounterEvent;
const nextTurn = { type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent;
const reset = { type: "resetEncounter", values: {} } satisfies DnD5eEncounterEvent;
const enableAuto = {
  type: "updateEncounterSettings",
  values: { patch: { automation: { zeroHpTransfer: "auto" } } },
} satisfies DnD5eEncounterEvent;

const bury = (targetId: number): DnD5eEncounterEvent => ({ type: "moveToGrave", values: { targetId } });
const saves = (successes: number, failures: number): DnD5eEncounterEvent =>
  ({ type: "setDeathSaves", values: { targetId: 0, successes, failures } });

function expectNoWrites(engine: RecordingEncounterEngine, before: ReturnType<RecordingEncounterEngine["snapshot"]>) {
  expect(engine.snapshot()).toEqual(before);
  expect(engine.snapshots).toEqual([]);
  expect(engine.memberships).toEqual([]);
  expect(engine.statuses).toEqual([]);
  expect(engine.combatEvents).toEqual([]);
}

test("HP requests accept explicit combatant, environment and unknown sources and may omit both source fields.", async () => {
  const engine = new RecordingEncounterEngine();
  const events: DnD5eEncounterEvent[] = [
    { type: "damage", values: { targetId: 0, amount: 2, source: { kind: "combatant", instanceId: 1 } } },
    { type: "heal", values: { targetId: 0, amount: 1, source: { kind: "environment" } } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 2, source: { kind: "unknown" } } },
    { type: "damage", values: { targetId: 0, amount: 1 } },
  ];

  expect((await engine.dispatch(encounterRequest(events), gm)).appliedEvents).toEqual(events);
  expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 9, tempHp: 1 });
  expect(engine.combatEvents.map(row => row.source_kind)).toEqual(["combatant", "environment", "unknown", "unknown"]);
});

test("A single temp HP edit checks a supplied version, while legacy singles still work without one.", async () => {
  const engine = new RecordingEncounterEngine(encounterState(undefined, { version: 1 }));
  const before = engine.snapshot();
  const grant = { type: "setTempHp", values: { targetId: 0, tempHp: 8 } } satisfies DnD5eEncounterEvent;
  await expect(engine.dispatch(encounterRequest([grant], { baseVersion: 0 }), gm)).rejects.toThrow();
  expectNoWrites(engine, before);

  await engine.dispatch(encounterRequest([grant], { baseVersion: 1 }), gm);
  expect(engine.snapshot().entityStates[0].tempHp).toBe(8);
  await engine.dispatch(encounterRequest([{ type: "setTempHp", values: { targetId: 0, tempHp: 0 } }]), gm);
  expect(engine.snapshot().entityStates[0].tempHp).toBe(0);
});

test("A repeated recipient invalidates a homogeneous HP request even when the amounts differ.", async () => {
  const engine = new RecordingEncounterEngine();
  const before = engine.snapshot();
  const batches: DnD5eEncounterEvent[][] = [
    [damage(0, 1), damage(0, 2)],
    [1, 2].map(amount => ({ type: "heal", values: { targetId: 0, amount } })),
    [1, 2].map(tempHp => ({ type: "setTempHp", values: { targetId: 0, tempHp } })),
  ];
  for (const events of batches) {
    await expect(engine.dispatch(encounterRequest(events, { baseVersion: before.version }), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
  }
});

test("A reviewed hit shares its request with no other command, and nothing in that request applies.", async () => {
  const engine = new RecordingEncounterEngine();
  const before = engine.snapshot();
  const review: DnD5eEncounterEvent = { type: "reviewDamage", values: {
    encounterId: 12, runId: null, source: null, actionSource: { kind: "unknown" }, mode: "resolved", expression: "4", amount: 4,
    recipients: [{ recipient: { instanceId: 1, templateId: 101 }, facts: { targetId: 1, status: "known", defenses: [] }, share: "full" }],
  } };
  for (const events of [[review, damage(0, 1)], [damage(0, 1), review], [review, review], [reset, review]]) {
    await expect(engine.dispatch(encounterRequest(events), gm)).rejects.toThrow("separate request");
    expectNoWrites(engine, before);
  }
});

test("A stale heal delta still applies to every selected combatant during setup.", async () => {
  const entities = [encounterEntity(0, { currentHp: 7 }), encounterEntity(1, { currentHp: 4 })];
  const engine = new RecordingEncounterEngine(encounterState(entities, { phase: "setup", version: 2 }));
  await engine.dispatch(encounterRequest([
    { type: "heal", values: { targetId: 0, amount: 1 } },
    { type: "heal", values: { targetId: 1, amount: 1 } },
  ], { baseVersion: 1 }), gm);
  expect(engine.snapshot().entityStates.map(row => row.currentHp)).toEqual([8, 5]);
});

test("A stale heal delta can still reach all 500 distinct recipients.", async () => {
  // Check the limit in one request without recalculating setup initiative after every heal.
  const entities = Array.from({ length: 500 }, (_, id) => encounterEntity(id, { currentHp: 7 }));
  const { draft, executor } = restartedFight("startCombat", entities);
  const events = entities.map(({ instanceId: targetId }): DnD5eEncounterEvent =>
    ({ type: "heal", values: { targetId, amount: 1 } }));
  expect(await executor.applyRequest(encounterRequest(events, { baseVersion: 5 }), gm)).toEqual(events);
  expect(draft.entityStates.map(row => row.currentHp)).toEqual(Array(500).fill(8));
});

test("A hit on 501 combatants who are all in the fight is refused before it can write.", async () => {
  const entities = Array.from({ length: 501 }, (_, id) => encounterEntity(id));
  const engine = new RecordingEncounterEngine(encounterState(entities));
  const before = engine.snapshot();
  await expect(engine.dispatch(encounterRequest(entities.map(row => damage(row.instanceId, 1))), gm)).rejects.toThrow();
  expectNoWrites(engine, before);
});

test("An invalid source shape rejects the whole HP batch before it can write.", async () => {
  const engine = new RecordingEncounterEngine();
  const before = engine.snapshot();
  const invalidSources = [
    null, 1, [], "environment", {}, { kind: "spell" }, { kind: "combatant" },
    { kind: "combatant", instanceId: -1 }, { kind: "combatant", instanceId: 1.5 },
    { kind: "combatant", instanceId: "1" }, { kind: "combatant", instanceId: 1, extra: true },
    { kind: "unknown", instanceId: 1 }, { kind: "environment", extra: false },
  ];
  const hpEvents: DnD5eEncounterEvent[] = [
    damage(0, 1),
    { type: "heal", values: { targetId: 0, amount: 1 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 1 } },
  ];
  for (const event of hpEvents) {
    for (const source of invalidSources) {
      const malformed = { ...event, values: { ...event.values, source } } as DnD5eEncounterEvent;
      await expect(engine.dispatch(encounterRequest([damage(0, 2), malformed]), gm)).rejects.toThrow("Invalid DnD5e event");
      expectNoWrites(engine, before);
    }
  }
});

test("Fractional and out-of-range HP amounts are refused with no snapshot or log writes.", async () => {
  const engine = new RecordingEncounterEngine();
  const before = engine.snapshot();
  for (const amount of [0.5, 2_147_483_648]) {
    const events: DnD5eEncounterEvent[] = [
      damage(0, amount),
      { type: "heal", values: { targetId: 0, amount } },
      { type: "setTempHp", values: { targetId: 0, tempHp: amount } },
      { type: "setHp", values: { targetId: 0, hp: amount } },
      { type: "setCurrentHp", values: { targetId: 0, hp: amount } },
      { type: "restoreFromGrave", values: { targetId: 0, hp: amount } },
    ];
    for (const event of events) {
      await expect(engine.dispatch(encounterRequest([damage(0, 2), event]), gm)).rejects.toThrow("Invalid DnD5e event");
      expectNoWrites(engine, before);
    }
  }
});

test("A Move or Restore in a running fight applies only on the board it was judged on, and never without naming one", async () => {
  const restore = (hp: number): DnD5eEncounterEvent => ({ type: "restoreFromGrave", values: { targetId: 1, hp } });
  for (const event of [bury(0), restore(2)]) {
    const board = encounterState([encounterEntity(0), encounterEntity(1, { inGrave: true, currentHp: 0 })], { version: 5 });
    const engine = new RecordingEncounterEngine(board);
    const before = engine.snapshot();
    for (const options of [{}, { baseVersion: 4 }]) {
      await expect(engine.dispatch(encounterRequest([event], options), gm)).rejects.toThrow("The encounter changed");
      expectNoWrites(engine, before);
    }
    await engine.dispatch(encounterRequest([event], { baseVersion: 5 }), gm);
    expect(engine.snapshot().version).toBe(6);
  }
});

test("A Restore above the maximum is refused in every phase and the maximum stays", async () => {
  for (const phase of ["setup", "running"] as const) {
    const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0, { inGrave: true, currentHp: 0 }), encounterEntity(1)], { phase }));
    const before = engine.snapshot();
    const restore = (hp: number) => encounterRequest([{ type: "restoreFromGrave", values: { targetId: 0, hp } }], { baseVersion: 0 });
    await expect(engine.dispatch(restore(11), gm)).rejects.toThrow("Maximum 10 HP. Change maximum HP separately.");
    expectNoWrites(engine, before);
    await engine.dispatch(restore(10), gm);
    expect(engine.snapshot().entityStates[0]).toMatchObject({ currentHp: 10, maxHp: 10, inGrave: false });
  }
});

test("Adding an entity replaces client name and HP with the template values while retaining its hidden flag and leaving the request unchanged.", async () => {
  const draft = structuredClone(encounterState([]));
  const profile = combatProfile(100, { name: "Goblin", hp: 7 });
  const handler = new DnD5eRequestExecutor(draft, async (ids) => ids.includes(profile.id) ? [profile] : []);
  const request = encounterRequest([{
    type: "addEntity",
    values: { templateId: 100, name: "Tarrasque", hp: 999, currentHp: 1, hidden: true },
  }]);
  const before = structuredClone(request);

  expect(await handler.applyRequest(request, gm)).toEqual([{
    type: "addEntity", values: { templateId: 100, name: "Goblin", hp: 7, hidden: true },
  }]);
  expect(draft.entityStates).toMatchObject([{ templateId: 100, maxHp: 7, currentHp: 7, hidden: true }]);
  expect(request).toEqual(before);
});

test("Adding a PC uses stored current HP capped at maximum, including zero; null falls back to full HP and non-PC carried HP is ignored.", async () => {
  for (const [role, storedHp, appliedHp, currentHp] of [
    ["pc", 5, 5, 5],
    ["pc", 0, 0, 0],
    ["pc", 30, 12, 12],
    ["pc", null, undefined, 12],
    ["npc", 3, undefined, 12],
    ["creature", 4, undefined, 12],
  ] as const) {
    const draft = structuredClone(encounterState([]));
    const profile = combatProfile(100, { role, hp: 12, currentHp: storedHp });
    const handler = new DnD5eRequestExecutor(draft, async (ids) => ids.includes(profile.id) ? [profile] : []);
    const applied = await handler.applyRequest(encounterRequest([addEntity(100)]), gm);

    expect(applied).toEqual([{
      type: "addEntity",
      values: { templateId: 100, name: profile.name, hp: 12, ...(appliedHp === undefined ? {} : { currentHp: appliedHp }) },
    }]);
    expect(draft.entityStates).toMatchObject([{ currentHp, maxHp: 12 }]);
  }
});

test("A missing add-entity template or HP target profile rejects the entire dispatch without a partial change.", async () => {
  const engine = new RecordingEncounterEngine(encounterState(), async (ids) =>
    ids.filter((id) => id === 100).map((id) => combatProfile(id)));
  const before = engine.snapshot();

  for (const rejected of [addEntity(999), damage(1, 1), damage(99, 1)]) {
    await expect(engine.dispatch(encounterRequest([damage(0, 2), rejected]), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
  }
});

test("A positive-to-zero HP change automatically buries eligible creatures and NPCs in the same operation. (damage, setHp, setCurrentHp; opted-out NPC.)", async () => {
  const hpEvents: DnD5eEncounterEvent[] = [
    damage(0, 10),
    { type: "setHp", values: { targetId: 0, hp: 0 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 0 } },
  ];
  for (const role of ["creature", "npc"] as const) {
    for (const event of hpEvents) {
      const profile = combatProfile(100, { role, settings: { combat: { deathSaves: false } } });
      const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0)], { settings: auto }), async () => [profile]);

      const operation = await engine.dispatch(encounterRequest([event]), gm);

      expect(operation.appliedEvents).toEqual([event, buried(0, 1)]);
      expect(engine.snapshot()).toMatchObject({ initiativeOrder: [], entityStates: [{ currentHp: 0, inGrave: true }] });
      expect(engine.snapshots).toEqual([engine.snapshot()]);
    }
  }
});

test("Automation never buries PCs, death-save NPCs, already buried members, manual-mode members or members protected by temporary HP.", async () => {
  const cases = [
    { profile: combatProfile(100, { role: "pc" }), entity: encounterEntity(0), settings: auto, hp: 0, tempHp: 0 },
    { profile: combatProfile(100, { role: "npc", settings: { combat: { deathSaves: true } } }), entity: encounterEntity(0), settings: auto, hp: 0, tempHp: 0 },
    { profile: combatProfile(100), entity: encounterEntity(0), settings: resolveEncounterSettings(), hp: 0, tempHp: 0 },
    { profile: combatProfile(100), entity: encounterEntity(0, { tempHp: 12 }), settings: auto, hp: 10, tempHp: 2 },
  ];
  for (const { profile, entity, settings, hp, tempHp } of cases) {
    const engine = new RecordingEncounterEngine(encounterState([entity], { settings }), async () => [profile]);
    const hit = damage(0, 10);

    expect((await engine.dispatch(encounterRequest([hit]), gm)).appliedEvents).toEqual([hit]);
    expect(engine.snapshot().entityStates).toMatchObject([{ inGrave: entity.inGrave, currentHp: hp, tempHp }]);
    expect(engine.snapshot().initiativeOrder).toEqual([0]);
  }

  const buried = new RecordingEncounterEngine(encounterState([encounterEntity(0, { inGrave: true })], { settings: auto }));
  const hit = damage(0, 10);
  const heal = { type: "heal", values: { targetId: 0, amount: 5 } } satisfies DnD5eEncounterEvent;
  expect((await buried.dispatch(encounterRequest([hit]), gm)).appliedEvents).toEqual([hit]);
  expect(buried.snapshot()).toMatchObject({ initiativeOrder: [], entityStates: [{ currentHp: 0, inGrave: true }] });
  expect((await buried.dispatch(encounterRequest([heal]), gm)).appliedEvents).toEqual([heal]);
  expect(buried.snapshot()).toMatchObject({ initiativeOrder: [], entityStates: [{ currentHp: 5, inGrave: true }] });
});

test("Enabling automation, loading zero HP and damaging an already-zero member never cause retroactive burial.", async () => {
  const zeroHp = [encounterEntity(0, { currentHp: 0 })];
  const manual = new RecordingEncounterEngine(encounterState(zeroHp));
  const loadedAuto = new RecordingEncounterEngine(encounterState(zeroHp, { settings: auto }));

  expect((await manual.dispatch(encounterRequest([enableAuto]), gm)).appliedEvents).toEqual([enableAuto]);
  for (const engine of [manual, loadedAuto]) {
    expect(engine.snapshot()).toMatchObject({ settings: auto, initiativeOrder: [0], entityStates: [{ currentHp: 0, inGrave: false }] });
    const hit = damage(0, 3);
    expect((await engine.dispatch(encounterRequest([hit]), gm)).appliedEvents).toEqual([hit]);
    expect(engine.snapshot()).toMatchObject({ initiativeOrder: [0], entityStates: [{ currentHp: 0, inGrave: false }] });
  }
});

test("New requests consult current NPC settings and controllers across copies and encounters without retroactively burying zero-HP copies.", async () => {
  let profile = combatProfile(100, {
    role: "npc", settings: { combat: { deathSaves: true } }, controllerUserIds: [player.id],
  });
  const copies = [encounterEntity(0), encounterEntity(1, { templateId: 100 })];
  const loadProfiles = async (ids: number[]) => ids.includes(profile.id) ? [profile] : [];
  const settings = resolveEncounterSettings({ automation: { zeroHpTransfer: "auto" }, visibility: { monsterHp: "exact" } });
  const first = new RecordingEncounterEngine(encounterState(copies, { settings }), loadProfiles);
  const second = new RecordingEncounterEngine(encounterState(copies, { id: 13, settings }), loadProfiles);
  const firstHit = damage(0, 10);
  expect((await first.dispatch(encounterRequest([firstHit]), player)).appliedEvents).toEqual([firstHit]);
  expect(first.snapshot().entityStates[0]).toMatchObject({ currentHp: 0, inGrave: false });
  const tempHp = { type: "setTempHp", values: { targetId: 1, tempHp: 1 } } satisfies DnD5eEncounterEvent;
  expect((await second.dispatch(encounterRequest([tempHp], { encounterId: 13 }), player)).appliedEvents).toEqual([tempHp]);

  profile = combatProfile(100, {
    role: "npc", settings: { combat: { deathSaves: false } }, controllerUserIds: [otherPlayer.id],
  });
  for (const engine of [first, second]) {
    const before = engine.snapshot();
    const hit = encounterRequest([damage(0, 10), damage(1, 11)], { encounterId: before.id });
    await expect(engine.dispatch(hit, player)).rejects.toThrow(EncounterAuthorizationError);
    expect(engine.snapshot()).toEqual(before);
    const operation = await engine.dispatch(hit, otherPlayer);
    expect(operation.appliedEvents).toEqual(engine === first
      ? [damage(0, 10), damage(1, 11), buried(1, 2)]
      : [damage(0, 10), buried(0, 2), damage(1, 11), buried(1, 2)]);
    expect(engine.snapshot().entityStates).toMatchObject([
      { currentHp: 0, inGrave: engine === second },
      { currentHp: 0, inGrave: true },
    ]);
  }
});

test("Replaying authoritative template-rewritten and generated burial events reproduces the engine result without loading client templates.", async () => {
  const engine = new RecordingEncounterEngine(encounterState([], { settings: auto }),
    async () => [combatProfile(100, { name: "Goblin", hp: 7 })]);
  const replay = engine.snapshot();

  const added = await engine.dispatch(encounterRequest([addEntity(100)]), gm);
  const hit = damage(0, 7);
  const burial = await engine.dispatch(encounterRequest([hit]), gm);
  expect(added.appliedEvents).toEqual([{ type: "addEntity", values: { templateId: 100, name: "Goblin", hp: 7 } }]);
  expect(burial.appliedEvents).toEqual([hit, buried(0, 2)]);

  for (const operation of [added, burial]) {
    for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(replay, event);
    replay.version = operation.version;
  }
  expect(replay).toEqual(engine.snapshot());
});

test("A third success stabilizes a PC or opted-in NPC after counting the actual save once. Three failures still take precedence.", async () => {
  for (const role of ["pc", "npc"] as const) {
    const profile = combatProfile(100, { role, settings: role === "pc" ? {} : { combat: { deathSaves: true } } });
    const engine = new RecordingEncounterEngine(
      encounterState([encounterEntity(0, { currentHp: 0, deathSaveSuccesses: 2, deathSaveFailures: 1 })], { settings: auto }), async () => [profile],
    );

    const third = saves(3, 1);
    const request = encounterRequest([third]);
    const operation = await engine.dispatch(request, gm);
    expect(await engine.dispatch(request, gm)).toEqual(operation);
    expect(operation.appliedEvents).toEqual([third, { type: "stabilize", values: { targetId: 0 } }]);
    expect(engine.combatEvents).toMatchObject([{ event_type: "death_save", death_save_outcome: "success" }]);
    expect(engine.snapshot()).toMatchObject({
      initiativeOrder: [0],
      entityStates: [{ inGrave: false, currentHp: 0, stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 }],
    });
    expect(engine.snapshots.at(-1)).toEqual(engine.snapshot());

    const correction = saves(3, 3);
    expect((await engine.dispatch(encounterRequest([correction]), gm)).appliedEvents).toEqual([correction]);
    const [target] = engine.snapshot().entityStates;
    expect(target).toMatchObject({ inGrave: false, currentHp: 0, deathSaveSuccesses: 3, deathSaveFailures: 3 });
    expect(target.stable).toBeUndefined();
  }
});

test("Nonzero death-save counters are rejected for positive HP, buried members, creatures and opted-out NPCs, while an authorized counter clear remains possible.", async () => {
  const cases = [
    [combatProfile(100, { role: "pc" }), encounterEntity(0)],
    [combatProfile(100, { role: "pc" }), encounterEntity(0, { currentHp: 0, inGrave: true })],
    [combatProfile(100), encounterEntity(0, { currentHp: 0 })],
    [combatProfile(100, { role: "npc", settings: { combat: { deathSaves: false } } }), encounterEntity(0, { currentHp: 0 })],
  ] as const;
  for (const [profile, entity] of cases) {
    const engine = new RecordingEncounterEngine(
      encounterState([{ ...entity, deathSaveSuccesses: 1, deathSaveFailures: 2 }]), async () => [profile],
    );
    const before = engine.snapshot();

    await expect(engine.dispatch(encounterRequest([saves(0, 1)]), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
    const clear = saves(0, 0);
    expect((await engine.dispatch(encounterRequest([clear]), gm)).appliedEvents).toEqual([clear]);
    expect(engine.snapshot().entityStates).toEqual([{ ...before.entityStates[0], deathSaveSuccesses: 0, deathSaveFailures: 0 }]);
  }
});

test("Phase commands in the wrong phase reject dispatch without changing state or version. (start outside setup, end or next outside running.)", async () => {
  for (const [phase, events] of [
    ["setup", [endCombat, turnRequest(encounterState())]],
    ["running", [startCombat]],
    ["ended", [startCombat, endCombat, turnRequest(encounterState())]],
  ] as const) {
    const engine = new RecordingEncounterEngine(encounterState(undefined, { phase, version: 7 }));
    const before = engine.snapshot();
    for (const event of events) {
      await expect(engine.dispatch(encounterRequest([event]), gm)).rejects.toThrow();
      expectNoWrites(engine, before);
    }
  }
});

test("Starting combat rejects an empty initiative, including when every member is buried.", async () => {
  for (const entities of [[], [encounterEntity(0, { inGrave: true })]]) {
    const engine = new RecordingEncounterEngine(encounterState(entities, { phase: "setup" }));
    const before = engine.snapshot();
    expect(before.initiativeOrder).toEqual([]);
    await expect(engine.dispatch(encounterRequest([startCombat]), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
  }
});

test("Starting HP is refused for a player, a changed board, a later phase or a board without locked characters, and plain Start still works.", async () => {
  const start = (expectedVersion: number): DnD5eEncounterEvent => ({ type: "startCombat", values: { openingHp: {
    expectedVersion, choices: [{ instanceId: 0, hp: "full", reviewed: { carryRevision: 0, currentHp: 7, maxHp: 10, fullHp: 10, tempHp: 0, source: null } }],
  } } });
  const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0, { currentHp: 7, affiliation: "party" })], { phase: "setup", version: 4 }));
  const before = engine.snapshot();
  await expect(engine.dispatch(encounterRequest([start(4)]), player)).rejects.toBeInstanceOf(EncounterAuthorizationError);
  await expect(engine.dispatch(encounterRequest([start(3)]), gm)).rejects.toThrow("Review starting HP");
  await expect(engine.dispatch(encounterRequest([start(4)]), gm)).rejects.toThrow("locked characters");
  // Losing the wrapper must not turn a reviewed Start into a plain one.
  const { openingHp } = start(4).values as { openingHp: object };
  const unwrapped = { type: "startCombat", values: openingHp } as DnD5eEncounterEvent;
  await expect(engine.dispatch(encounterRequest([unwrapped]), gm)).rejects.toThrow("Invalid DnD5e event");
  await expect(engine.dispatch(encounterRequest([reset, unwrapped]), gm)).rejects.toThrow("Invalid DnD5e event");
  expectNoWrites(engine, before);

  // The recorded Start tells replay to put blank scores after every entered one.
  expect((await engine.dispatch(encounterRequest([startCombat]), gm)).appliedEvents)
    .toEqual([{ type: "startCombat", values: { blanksLast: true } }]);
  expect(engine.snapshot()).toMatchObject({ phase: "running", entityStates: [{ currentHp: 7 }] });
  await expect(engine.dispatch(encounterRequest([start(5)]), gm)).rejects.toThrow("already started");
  await engine.dispatch(encounterRequest([endCombat]), gm);
  await expect(engine.dispatch(encounterRequest([start(6)]), gm)).rejects.toThrow("Combat has ended");
});

test("Membership, HP and initiative edits are available in setup and running phases, and reset returns either to setup.", async () => {
  for (const phase of ["setup", "running"] as const) {
    const engine = new RecordingEncounterEngine(encounterState(undefined, { phase }));
    const events: DnD5eEncounterEvent[] = [
      removeEntity(1), addEntity(102), damage(0, 4), { type: "setInitiative", values: { targetId: 0, initiative: 22 } },
    ];
    const operation = await engine.dispatch(encounterRequest(events), gm);
    expect(operation.appliedEvents.map(({ type }) => type)).toEqual(events.map(({ type }) => type));
    expect(engine.snapshot()).toMatchObject({
      phase, entityStates: [{ instanceId: 0, currentHp: 6, initiative: 22 }, { instanceId: 2, templateId: 102 }],
    });
    expect(engine.memberships).toEqual([new Map([[100, 1], [102, 1]])]);
    expect((await engine.dispatch(encounterRequest([reset]), gm)).appliedEvents).toEqual([reset]);
    expect(engine.snapshot()).toMatchObject({ phase: "setup", currentRound: 0, currentTurn: 0, version: 2 });
  }
});

test("A total typed in setup is saved with its Dexterity place, and an equal or unknown score leaves the stored order alone.", async () => {
  const cases: { scores: (number | null)[]; stored: string[] }[] = [
    { scores: [10, 12, 18], stored: ["actor:2", "actor:0", "actor:1"] },
    { scores: [10, 12, 10], stored: ["actor:0", "actor:1", "actor:2"] },
    { scores: [10, 12, null], stored: ["actor:0", "actor:1", "actor:2"] },
  ];
  // The two that already tie stand in the order the GM gave them, against their Dexterity.
  const members = [encounterEntity(0, { initiative: 15 }), encounterEntity(1, { initiative: 15 }), encounterEntity(2, { initiative: 4 })];
  for (const { scores, stored } of cases) {
    for (const legacy of [true, false]) {
      const engine = new RecordingEncounterEngine(encounterState(structuredClone(members), { phase: "setup" }),
        async ids => ids.map(id => combatProfile(id, { dexterity: scores[id - 100] })));
      const typed: DnD5eEncounterEvent = legacy ? { type: "setInitiative", values: { targetId: 2, initiative: 15 } }
        : { type: "roster", values: { expectedVersion: 0, command: { type: "initiative", instanceId: 2, initiative: 15 } } };
      const { appliedEvents } = await engine.dispatch(encounterRequest([typed]), gm);
      expect(turnSlots(rosterState(engine.snapshot())).map(slot => slot.id)).toEqual(stored);
      expect(appliedEvents.slice(1)).toEqual(stored.at(-1) === "actor:2" ? []
        : [{ type: "rosterChange", values: { type: "order", positions: stored } }]);
      expect(engine.snapshot().version).toBe(1);
    }
  }
});

test("An ended fight refuses every GM edit, alone or in a batch, and Reset reopens setup for edits and a new Start.", async () => {
  const initiative = { type: "setInitiative", values: { targetId: 0, initiative: 22 } } satisfies DnD5eEncounterEvent;
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: 7, command } });
  const edits: DnD5eEncounterEvent[] = [
    damage(0, 4), { type: "heal", values: { targetId: 0, amount: 1 } }, { type: "setTempHp", values: { targetId: 0, tempHp: 3 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 3 } }, { type: "setHp", values: { targetId: 0, hp: 30 } },
    initiative, enableAuto, { type: "setHidden", values: { targetId: 0, hidden: true } }, conditions,
    addEntity(102), removeEntity(1), bury(1),
    roster({ type: "initiative", instanceId: 0, initiative: 22 }), roster({ type: "park", memberIds: [1] }),
  ];
  const engine = new RecordingEncounterEngine(encounterState(undefined, { phase: "ended", version: 7 }));
  const before = engine.snapshot();
  for (const event of edits) {
    await expect(engine.dispatch(encounterRequest([event]), gm)).rejects.toThrow("Combat has ended");
    expectNoWrites(engine, before);
  }
  // Effects are resolved before the phase check and already have their own refusal.
  const exhaustion = { type: "effect", values: { type: "exhaustion", instanceId: 0, level: 1 } } satisfies DnD5eEncounterEvent;
  for (const event of [bless, exhaustion]) {
    await expect(engine.dispatch(encounterRequest([event], { baseVersion: 7 }), gm)).rejects.toThrow(/unavailable/i);
    expectNoWrites(engine, before);
  }
  await expect(engine.dispatch(encounterRequest([reset, startCombat, endCombat, damage(0, 4)]), gm)).rejects.toThrow("Combat has ended");
  expectNoWrites(engine, before);

  const running = new RecordingEncounterEngine();
  const live = running.snapshot();
  await expect(running.dispatch(encounterRequest([damage(0, 4), endCombat, initiative]), gm)).rejects.toThrow("Combat has ended");
  expectNoWrites(running, live);

  await engine.dispatch(encounterRequest([reset, addEntity(102), initiative, startCombat, damage(0, 4)]), gm);
  expect(engine.snapshot()).toMatchObject({
    phase: "running", version: 8, entityStates: [{ currentHp: 6, initiative: 22 }, {}, { templateId: 102 }],
  });
});

test("An operation recorded after End by an older server still replays.", () => {
  const board = normalizeDnD5eEncounterState(encounterState(undefined, { phase: "ended" }));
  DnD5eEventProcessor.applyEvent(board, damage(0, 4));
  DnD5eEventProcessor.applyEvent(board, enableAuto);
  expect(board).toMatchObject({ phase: "ended", settings: auto, entityStates: [{ currentHp: 6 }, {}] });
});

test("Only a GM can change membership, phase, settings, graves, hidden state or maximum HP even when a player controls the target.", async () => {
  const { displayName: name = "", templateId } = encounterEntity(0);
  const { role } = combatProfile(templateId);
  const identities = { 0: { name, role, disguised: role !== "pc", art: { kind: role === "pc" ? "template" as const : "token" as const } } };
  const cases: {
    event: DnD5eEncounterEvent;
    initial?: ReturnType<typeof encounterState>;
    applied?: DnD5eEncounterEvent;
    expected: object;
  }[] = [
    { event: addEntity(102), expected: { entityStates: [{ templateId: 100 }, { templateId: 102 }] } },
    { event: removeEntity(0), applied: { type: "removeEntity", values: { instanceId: 0, name: combatProfile(templateId).name } }, expected: { entityStates: [] } },
    { event: startCombat, initial: encounterState([encounterEntity(0)], { phase: "setup" }), expected: { phase: "running" } },
    { event: endCombat, applied: { type: "endCombat", values: { identities } }, expected: { phase: "ended", finalIdentities: identities } },
    { event: reset, expected: { phase: "setup" } },
    { event: enableAuto, expected: { settings: auto } },
    { event: bury(0), applied: buried(0, 1, { automatic: false }), expected: { entityStates: [{ inGrave: true }] } },
    {
      event: { type: "restoreFromGrave", values: { targetId: 0, hp: 2 } },
      initial: encounterState([encounterEntity(0, { inGrave: true, currentHp: 0 })]),
      expected: { initiativeOrder: [0], entityStates: [{ inGrave: false, currentHp: 2 }] },
    },
    { event: { type: "setHidden", values: { targetId: 0, hidden: true } }, expected: { entityStates: [{ hidden: true }] } },
    { event: { type: "setHp", values: { targetId: 0, hp: 14 } }, expected: { entityStates: [{ maxHp: 14, currentHp: 14 }] } },
  ];
  for (const { event, initial = encounterState([encounterEntity(0)]), applied, expected } of cases) {
    const engine = new RecordingEncounterEngine(initial, async (ids) =>
      ids.map((id) => combatProfile(id, { controllerUserIds: [player.id] })));
    const before = engine.snapshot();
    const request = encounterRequest([event], { baseVersion: 0 });

    await expect(engine.dispatch(request, player)).rejects.toThrow(EncounterAuthorizationError);
    expectNoWrites(engine, before);
    expect((await engine.dispatch(request, gm)).appliedEvents)
      .toEqual([event.type === "startCombat" ? { type: "startCombat", values: { blanksLast: true } } : applied ?? event]);
    expect(engine.snapshot()).toMatchObject(expected);
  }
});

async function dispatchAsGmAndTargetController(event: DnD5eEncounterEvent, initial: DnD5eEntityState) {
  const sourceControlledByOtherPlayer = encounterEntity(1);
  const loadProfiles = async (ids: number[]) => ids.map((id) =>
    combatProfile(id, { role: "pc", controllerUserIds: [id === initial.templateId ? player.id : otherPlayer.id] }));

  return Promise.all([gm, player].map(async (allowed) => {
    const engine = new RecordingEncounterEngine(encounterState([initial, sourceControlledByOtherPlayer]), loadProfiles);
    const request = encounterRequest([event]);
    const before = engine.snapshot();

    await expect(engine.dispatch(request, otherPlayer)).rejects.toThrow(EncounterAuthorizationError);
    expectNoWrites(engine, before);
    expect((await engine.dispatch(request, allowed)).appliedEvents).toEqual([event]);
    const after = engine.snapshot();
    expect(after.version).toBe(1);
    expect(after.entityStates[1]).toEqual(before.entityStates[1]);
    return after.entityStates[0];
  }));
}

test("During a running fight, a player with a visible combatant of their own may damage or heal any visible target; the GM always may.", async () => {
  // 0 is the other player's PC, 1 the player's own PC, 2 an uncontrolled creature.
  const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, {
    role: id === 102 ? "creature" : "pc",
    controllerUserIds: id === 100 ? [otherPlayer.id] : id === 101 ? [player.id] : [],
  }));
  const heal = { type: "heal", values: { targetId: 2, amount: 2 } } satisfies DnD5eEncounterEvent;
  for (const user of [gm, player, otherPlayer]) {
    const engine = new RecordingEncounterEngine(
      encounterState([encounterEntity(0), encounterEntity(1), encounterEntity(2, { currentHp: 5 })]), loadProfiles,
    );
    expect((await engine.dispatch(encounterRequest([damage(0, 3)]), user)).appliedEvents).toEqual([damage(0, 3)]);
    expect((await engine.dispatch(encounterRequest([damage(2, 1), heal]), user)).appliedEvents).toEqual([damage(2, 1), heal]);
    expect(engine.snapshot().entityStates.map(({ currentHp }) => currentHp)).toEqual([7, 10, 6]);
  }
});

test("Damage and healing are refused to an observer, for a hidden target, with only a hidden combatant of one's own, and outside a running fight.", async () => {
  const heal = (targetId: number) => ({ type: "heal", values: { targetId, amount: 1 } }) satisfies DnD5eEncounterEvent;
  const ownedBy = (owners: Record<number, number[]>) => async (ids: number[]) =>
    ids.map((id) => combatProfile(id, { controllerUserIds: owners[id] ?? [] }));
  const cases: { user: typeof player; entities: DnD5eEntityState[]; owners: Record<number, number[]>; phase?: "setup" | "ended"; targetId: number }[] = [
    // An observer: no combatant of their own.
    { user: otherPlayer, entities: [encounterEntity(0), encounterEntity(1)], owners: { 100: [player.id] }, targetId: 1 },
    // A hidden target, even one of the player's own.
    { user: player, entities: [encounterEntity(0), encounterEntity(1, { hidden: true })], owners: { 100: [player.id] }, targetId: 1 },
    { user: player, entities: [encounterEntity(0, { hidden: true }), encounterEntity(1)], owners: { 100: [player.id], 101: [player.id] }, targetId: 0 },
    // The player's only combatant is hidden.
    { user: player, entities: [encounterEntity(0, { hidden: true }), encounterEntity(1)], owners: { 100: [player.id] }, targetId: 1 },
    // Prep and an ended fight.
    { user: player, entities: [encounterEntity(0), encounterEntity(1)], owners: { 100: [player.id] }, phase: "setup", targetId: 1 },
    { user: player, entities: [encounterEntity(0), encounterEntity(1)], owners: { 100: [player.id] }, phase: "ended", targetId: 1 },
  ];
  for (const { user, entities, owners, phase, targetId } of cases) {
    for (const event of [damage(targetId, 2), heal(targetId)]) {
      const engine = new RecordingEncounterEngine(encounterState(entities, { phase }), ownedBy(owners));
      const before = engine.snapshot();
      await expect(engine.dispatch(encounterRequest([event]), user)).rejects.toThrow(EncounterAuthorizationError);
      expectNoWrites(engine, before);
    }
  }
  // The same edits are the GM's to make, except on the final board, which is locked for everyone.
  for (const { entities, owners, phase, targetId } of cases.filter(item => item.phase !== "ended")) {
    for (const event of [damage(targetId, 2), heal(targetId)]) {
      const engine = new RecordingEncounterEngine(encounterState(entities, { phase }), ownedBy(owners));
      expect((await engine.dispatch(encounterRequest([event]), gm)).appliedEvents).toEqual([event]);
    }
  }
});

test("A player's absolute changes, current HP, temporary HP, initiative and death saves, are refused outside a running fight and for a hidden own entity.", async () => {
  const events: DnD5eEncounterEvent[] = [
    { type: "setCurrentHp", values: { targetId: 0, hp: 0 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 4 } },
    { type: "setInitiative", values: { targetId: 0, initiative: 26 } },
  ];
  const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, { role: "pc", controllerUserIds: [player.id] }));
  for (const [phase, hidden] of [["setup", false], ["ended", false], ["running", true]] as const) {
    for (const event of [...events, saves(1, 0)]) {
      const engine = new RecordingEncounterEngine(
        encounterState([encounterEntity(0, { currentHp: 0, hidden }), encounterEntity(1)], { phase }), loadProfiles,
      );
      const before = engine.snapshot();
      await expect(engine.dispatch(encounterRequest([event]), player)).rejects.toThrow(EncounterAuthorizationError);
      expectNoWrites(engine, before);
    }
  }
});

test("Auto-burial within a batch blocks later player events against the new grave or without a combatant of their own", async () => {
  for (const [whoControls, secondTarget] of [[1, 0], [0, 1]] as const) {
    const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, {
      controllerUserIds: id === 100 + whoControls ? [player.id] : [],
    }));
    const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0), encounterEntity(1)], { settings: auto }), loadProfiles);
    const before = engine.snapshot();
    const hit = damage(0, 10);
    const heal: DnD5eEncounterEvent = { type: "heal", values: { targetId: secondTarget, amount: 2 } };
    await expect(engine.dispatch(encounterRequest([hit, heal]), player)).rejects.toThrow(EncounterAuthorizationError);
    expectNoWrites(engine, before);
    expect((await engine.dispatch(encounterRequest([hit]), player)).appliedEvents).toEqual([hit, buried(0, 1)]);
  }
});

test("A player may clear death saves only while their character is making them; the GM may clear them at any time.", async () => {
  const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, { role: "pc", controllerUserIds: [player.id] }));
  const engine = new RecordingEncounterEngine(
    encounterState([encounterEntity(0, { deathSaveSuccesses: 1 }), encounterEntity(1, { currentHp: 0, deathSaveFailures: 2 })]),
    loadProfiles,
  );
  const before = engine.snapshot();
  await expect(engine.dispatch(encounterRequest([saves(0, 0)]), player)).rejects.toThrow("Death saves require");
  expectNoWrites(engine, before);
  const clearOne = { type: "setDeathSaves", values: { targetId: 1, successes: 0, failures: 0 } } satisfies DnD5eEncounterEvent;
  expect((await engine.dispatch(encounterRequest([clearOne]), player)).appliedEvents).toEqual([clearOne]);
  expect((await engine.dispatch(encounterRequest([saves(0, 0)]), gm)).appliedEvents).toEqual([saves(0, 0)]);
});

test("Current HP assignment is allowed for the GM or target controller and rejected for other players.", async () => {
  const targets = await dispatchAsGmAndTargetController(
    { type: "setCurrentHp", values: { targetId: 0, hp: 7 } }, encounterEntity(0),
  );
  for (const target of targets) expect(target.currentHp).toBe(7);
});

test("Temporary HP assignment is allowed for the GM or target controller and rejected for other players.", async () => {
  const targets = await dispatchAsGmAndTargetController(
    { type: "setTempHp", values: { targetId: 0, tempHp: 4 } }, encounterEntity(0),
  );
  for (const target of targets) expect(target.tempHp).toBe(4);
});

test("A temporary HP correction is the GM's: the same player who may set the balance is refused, with nothing changed.", async () => {
  const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, { role: "pc", controllerUserIds: [player.id] }));
  const engine = new RecordingEncounterEngine(encounterState(), loadProfiles);
  const before = engine.snapshot();
  const correct = encounterRequest([{ type: "setTempHp", values: { targetId: 0, tempHp: 4, correction: true } }]);
  await expect(engine.dispatch(correct, player)).rejects.toThrow("Not authorized");
  expect(engine.snapshot()).toEqual(before);
  await engine.dispatch(encounterRequest([{ type: "setTempHp", values: { targetId: 0, tempHp: 4 } }]), player);
  await engine.dispatch(encounterRequest([{ type: "setTempHp", values: { targetId: 0, tempHp: 9, correction: true } }]), gm);
  expect(engine.snapshot().entityStates[0].tempHp).toBe(9);
});

test("Initiative assignment is allowed for the GM or target controller and rejected for other players.", async () => {
  const targets = await dispatchAsGmAndTargetController(
    { type: "setInitiative", values: { targetId: 0, initiative: 26 } }, encounterEntity(0),
  );
  for (const target of targets) expect(target.initiative).toBe(26);
});

test("Death-save assignment is allowed for the GM or target controller and rejected for other players. (Eligible target at zero HP.)", async () => {
  const targets = await dispatchAsGmAndTargetController(saves(2, 1), encounterEntity(0, { currentHp: 0 }));
  for (const target of targets) expect(target).toMatchObject({ deathSaveSuccesses: 2, deathSaveFailures: 1 });
});

test("A sole controller advances once, with a guarded request distinct from the replay event.", async () => {
  const loadProfiles = async (ids: number[]) => ids.map((id) => combatProfile(id, { controllerUserIds: [player.id] }));
  const engine = new RecordingEncounterEngine(encounterState(), loadProfiles);
  const before = engine.snapshot();

  const request = turnRequest(before, null, [{ controllerUserIds: [player.id], controllerRevision: 0 }]);
  const displayed = { baseVersion: before.version };
  for (const actor of [player, gm]) {
    await expect(engine.dispatch(encounterRequest([nextTurn]), actor)).rejects.toThrow();
    for (const values of [
      { ...request.values, token: { ...request.values.token, turnGeneration: 77 } },
      { ...request.values, controllers: [{ controllerUserIds: [], controllerRevision: 0 }] },
      { ...request.values, controllers: [{ controllerUserIds: [player.id], controllerRevision: 1 }] },
      { ...request.values, pendingIds: ["forged"], defer: true },
      { ...request.values, defer: true },
    ]) {
      await expect(engine.dispatch(encounterRequest([{ type: "advanceTurn", values }], displayed), actor)).rejects.toThrow();
    }
  }
  await expect(engine.dispatch(encounterRequest([request], displayed), otherPlayer)).rejects.toThrow(EncounterAuthorizationError);
  await expect(engine.dispatch(encounterRequest([damage(0, 1), request], displayed), gm)).rejects.toThrow();
  for (const baseVersion of [undefined, -1, 0.5, before.version + 1]) {
    await expect(engine.dispatch(encounterRequest([request], { baseVersion }), gm)).rejects.toThrow();
  }
  expectNoWrites(engine, before);
  expect((await engine.dispatch(encounterRequest([request], displayed), player)).appliedEvents).toEqual([nextTurn]);
  await expect(engine.dispatch(encounterRequest([request], { baseVersion: engine.snapshot().version }), gm)).rejects.toThrow();
  const after = engine.snapshot();
  expect(after.initiativeOrder[after.currentTurn]).toBe(1);
});

test("One forbidden event rejects an entire batch even after an allowed event, without persisting or consuming the request ID.", async () => {
  let controlsBoth = false;
  const engine = new RecordingEncounterEngine(encounterState(undefined, { version: 7 }), async (ids) =>
    ids.map((id) => combatProfile(id, { role: "pc", controllerUserIds: id === 100 || controlsBoth ? [player.id] : [] })));
  const before = engine.snapshot();
  const setOther = { type: "setCurrentHp", values: { targetId: 1, hp: 7 } } satisfies DnD5eEncounterEvent;
  const events = [damage(0, 2), setOther];
  const request = encounterRequest(events);

  await expect(engine.dispatch(request, player)).rejects.toThrow(EncounterAuthorizationError);
  expectNoWrites(engine, before);

  controlsBoth = true;
  expect(await engine.dispatch(request, player)).toMatchObject({
    causedByRequestId: request.requestId, version: 8, appliedEvents: events,
  });
  expect(engine.snapshot().entityStates).toMatchObject([{ currentHp: 8 }, { currentHp: 7 }]);
  expect(engine.snapshots).toEqual([engine.snapshot()]);
});

test("Malformed event shapes, unknown event types and missing required fields reject the whole request before any event applies.", async () => {
  const profileLookups: number[][] = [];
  const engine = new RecordingEncounterEngine(encounterState(), async (ids) => {
    profileLookups.push(ids);
    return ids.map((id) => combatProfile(id));
  });
  const before = engine.snapshot();
  const invalid: unknown[] = [
    null, 1, {}, { type: "damage" }, { type: "damage", values: null },
    { type: "damage", values: [] }, { type: "damage", values: 1 },
    { type: "unknownAction", values: {} }, { type: "damage", values: { targetId: 0 } },
    { type: "addEntity", values: { templateId: 100, hp: 1 } },
  ];
  for (const event of invalid) {
    await expect(engine.dispatch(encounterRequest([damage(0, 1), event as DnD5eEncounterEvent]), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
  }
  expect(profileLookups).toEqual([]);
});

test("Invalid numeric values, counter bounds, hidden flags and unsupported settings leaves reject writes while legal zero values and negative finite initiative work.", async () => {
  const engine = new RecordingEncounterEngine(
    encounterState([encounterEntity(0, { currentHp: 0 })]),
    async (ids) => ids.map((id) => combatProfile(id, { role: "pc" })),
  );
  const before = engine.snapshot();
  const invalid: unknown[] = [
    ...[-1, NaN, Infinity].flatMap((value) => [
      { type: "damage", values: { targetId: 0, amount: value } },
      { type: "setCurrentHp", values: { targetId: 0, hp: value } },
      { type: "setHp", values: { targetId: 0, hp: value } },
      { type: "setTempHp", values: { targetId: 0, tempHp: value } },
    ]),
    ...[-1, 0.5, NaN, Infinity].flatMap((id) => [
      { type: "damage", values: { targetId: 0, source: { kind: "combatant", instanceId: id }, amount: 1 } },
      { type: "removeEntity", values: { instanceId: id } },
    ]),
    ...[NaN, Infinity, -Infinity].map((initiative) => ({ type: "setInitiative", values: { targetId: 0, initiative } })),
    ...[-1, 0.5, 4, NaN].flatMap((value) => [saves(value, 0), saves(0, value)]),
    { type: "setHidden", values: { targetId: 0, hidden: "yes" } },
    { type: "addEntity", values: { templateId: 102, name: "Hidden", hp: 1, hidden: 1 } },
    { type: "addEntity", values: { templateId: 102, name: "Creature", hp: 0 } },
    { type: "updateEncounterSettings", values: { patch: { automation: { unknownLeaf: true } } } },
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: true } } } },
  ];
  for (const event of invalid) {
    await expect(engine.dispatch(encounterRequest([event as DnD5eEncounterEvent]), gm)).rejects.toThrow();
    expectNoWrites(engine, before);
  }

  const valid: DnD5eEncounterEvent[] = [
    { type: "setHp", values: { targetId: 0, hp: 8 } },
    { type: "damage", values: { targetId: 0, amount: 0 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 2 } },
    { type: "setInitiative", values: { targetId: 0, initiative: -2.5 } },
  ];
  expect((await engine.dispatch(encounterRequest(valid), gm)).appliedEvents).toEqual(valid);
  expect(engine.snapshot().entityStates).toMatchObject([{ maxHp: 8, currentHp: 8, tempHp: 2, initiative: -2.5 }]);
  const zero: DnD5eEncounterEvent[] = [
    { type: "setTempHp", values: { targetId: 0, tempHp: 0 } },
    { type: "damage", values: { targetId: 0, amount: 0 } },
    { type: "setHp", values: { targetId: 0, hp: 0 } },
  ];
  expect((await engine.dispatch(encounterRequest(zero), gm)).appliedEvents).toEqual(zero);
  for (const counter of [0, 1, 2, 3]) {
    const event = saves(counter, counter);
    expect((await engine.dispatch(encounterRequest([event]), gm)).appliedEvents).toEqual([event]);
    expect(engine.snapshot().entityStates).toMatchObject([{
      currentHp: 0, maxHp: 0, tempHp: 0, deathSaveSuccesses: counter, deathSaveFailures: counter,
    }]);
  }
});

/** A running fight at version 9 whose recorded Start is version 5. Only the journal query reaches the database. */
function restartedFight(kind = "startCombat", entities?: DnD5eEntityState[]) {
  const draft = normalizeDnD5eEncounterState(encounterState(entities, { version: 9 }));
  const lookups: number[][] = [];
  const executor = new DnD5eRequestExecutor(draft, async ids => {
    lookups.push(ids);
    return ids.map(id => combatProfile(id, { role: "pc", controllerUserIds: [player.id] }));
  });
  executor.transaction = {
    execute: async () => [[{ operation_version: 5, kind }], []],
  } as unknown as SqlExecutor;
  return { draft, executor, lookups };
}

const bless = { type: "effect", values: {
  type: "apply", source: 0, targets: [{ instanceId: 0 }, { instanceId: 1 }], preset: { name: "Bless" },
} } satisfies DnD5eEncounterEvent;
const conditions = { type: "setConditions", values: { targetId: 0, conditions: [] } } satisfies DnD5eEncounterEvent;

test("No request from before the current Start reaches expansion, whatever its type", async () => {
  const cases: [typeof gm, DnD5eEncounterEvent][] = [
    [player, bless], [player, { type: "setCurrentHp", values: { targetId: 0, hp: 3 } }],
    [player, { type: "setInitiative", values: { targetId: 0, initiative: 4 } }], [player, damage(1, 2)],
    [gm, conditions], [gm, bury(1)], [gm, { type: "restoreFromGrave", values: { targetId: 1, hp: 4 } }],
    [gm, { type: "setHp", values: { targetId: 0, hp: 30 } }], [gm, enableAuto], [gm, endCombat],
  ];
  for (const [user, event] of cases) {
    const { draft, executor, lookups } = restartedFight();
    const before = structuredClone(draft);
    await expect(executor.applyRequest(encounterRequest([event], { baseVersion: 4 }), user))
      .rejects.toThrow("Combat restarted");
    expect(draft).toEqual(before);
    expect(lookups).toEqual([]);
  }
});

test("A stale change made within the current fight, or without a recorded Start, is still accepted", async () => {
  for (const event of [damage(1, 2), bless]) {
    expect(await restartedFight().executor.applyRequest(encounterRequest([event], { baseVersion: 5 }), player)).toHaveLength(1);
    // Older clients sent no version, and an older fight can begin recording after its Start.
    expect(await restartedFight().executor.applyRequest(encounterRequest([event]), player)).toHaveLength(1);
    expect(await restartedFight("damage").executor.applyRequest(encounterRequest([event], { baseVersion: 4 }), player)).toHaveLength(1);
  }
});

test("A stale exact HP is refused in a running fight for the GM and the player, and an unversioned one from an older client still applies", async () => {
  const value = { type: "setCurrentHp", values: { targetId: 0, hp: 3 } } satisfies DnD5eEncounterEvent;
  for (const user of [gm, player]) for (const events of [[value], [damage(1, 2), value]]) {
    const { draft, executor } = restartedFight();
    const before = structuredClone(draft);
    await expect(executor.applyRequest(encounterRequest(events, { baseVersion: draft.version - 1 }), user)).rejects.toThrow("The encounter changed");
    expect(draft).toEqual(before);
    expect(await executor.applyRequest(encounterRequest(events), user)).toHaveLength(events.length);
  }
});

test("A replacement without a named concentration, as older clients send it, still needs the exact version", async () => {
  const replace = { type: "effect", values: { ...bless.values, preset: { name: "Bless", concentration: true }, concentration: "replace" } } satisfies DnD5eEncounterEvent;
  const { draft, executor } = restartedFight();
  const before = structuredClone(draft);
  await expect(executor.applyRequest(encounterRequest([replace], { baseVersion: draft.version - 1 }), player))
    .rejects.toThrow("Review the current effect");
  expect(draft).toEqual(before);
  expect(await executor.applyRequest(encounterRequest([replace], { baseVersion: draft.version }), player)).toHaveLength(1);
});

test("Of two devices that saw the same thing free only one marks it, and a mark from before the owner's new turn is refused", async () => {
  const engine = new RecordingEncounterEngine();
  const send = (event: DnD5eEncounterEvent) => engine.dispatch(encounterRequest([event], { baseVersion: 0 }), gm);
  const refused = async (event: DnD5eEncounterEvent, reason = "marked meanwhile") => {
    const before = engine.snapshot();
    await expect(send(event)).rejects.toThrow(reason);
    expect(engine.snapshot()).toEqual(before);
  };
  const first = reactionMark(engine.snapshot(), 1);
  await send(first);
  await refused(first);
  await send(reactionMark(engine.snapshot(), 1, false));
  await refused(reactionMark(engine.snapshot(), 1, false), "no mark to clear");
  // Another combatant's mark is not in the way, and one of two in a request would hide the other.
  await send(reactionMark(engine.snapshot(), 0));
  await expect(engine.dispatch(encounterRequest([first, reactionMark(engine.snapshot(), 0, false)], { baseVersion: 0 }), gm)).rejects.toThrow("one thing");
  await engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  await refused(first);
  await send(reactionMark(engine.snapshot(), 1));
});

test("A mark or a named reaction from before the current Start, or that names no board, is refused though start and count match", async () => {
  const { draft } = restartedFight();
  const use = { type: "useReaction", values: { targetId: 0, key: "shield", override: false,
    expected: { build: 0, play: 0, reaction: reactionSeen(draft, 0) } } } as DnD5eEncounterEvent;
  for (const [event, version, reason] of [reactionMark(draft, 0), use].flatMap(event =>
    [[event, 4, "Combat restarted"], [event, undefined, "Read the board again"], [event, 10, "Read the board again"]] as const)) {
    const fight = restartedFight();
    await expect(fight.executor.applyRequest(encounterRequest([event], { baseVersion: version }), gm)).rejects.toThrow(reason);
    expect(fight.draft).toEqual(draft);
  }
  // Another board of the same fight is no reason to refuse.
  expect(await restartedFight().executor.applyRequest(encounterRequest([reactionMark(draft, 0)], { baseVersion: 5 }), gm)).toHaveLength(1);
});

test("A GM can replace a combatant's plain conditions during a fight", async () => {
  expect((await new RecordingEncounterEngine().dispatch(encounterRequest([conditions]), gm)).appliedEvents).toEqual([conditions]);
});

test("In play every change of who shares a turn is refused by name while the turns are not all waiting or all finished", async () => {
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0, { displayName: "Merchant", privateLabel: "Vampire" }), encounterEntity(1), encounterEntity(2), encounterEntity(3),
  ]));
  const send = (...commands: RosterRequest[]) => engine.dispatch(encounterRequest(commands.map(command =>
    ({ type: "roster", values: { expectedVersion: engine.snapshot().version, command } }))), gm);
  const refused = async (reason: string, ...requests: RosterRequest[][]) => {
    const before = engine.snapshot();
    const saved = engine.snapshots.length;
    for (const commands of requests) {
      await expect(send(...commands)).rejects.toThrow(reason);
      expect(engine.snapshot()).toEqual(before);
      expect(engine.snapshots).toHaveLength(saved);
    }
  };
  const advance = () => engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  await send({ type: "group", name: "Pack", memberIds: [2, 3], rollerId: 2 });
  const join: RosterRequest = { type: "join", groupId: 1, memberIds: [0] };
  await refused("Vampire is acting now. Finish Vampire’s turn", [join], [{ type: "group", name: "Duo", memberIds: [0, 1], rollerId: 0 }]);
  await advance();
  await refused("Vampire has acted and Pack is waiting. Changing who shares these turns now would cost Pack a turn. Try again after Pack acts.",
    [join], [{ type: "group", name: "Horde", memberIds: [0, 2, 3], rollerId: 2 }]);
  // One refused step takes the whole request with it, the allowed split included.
  await refused("Vampire has acted and Template 102 is waiting", [{ type: "split", memberIds: [3] }, join]);
  await advance();
  await refused("Pack is acting now. Finish Pack’s turn", [join], [{ type: "split", memberIds: [3] }],
    [{ type: "editGroup", groupId: 1, memberIds: [3, 2] }]);
  // Its name is not membership.
  await send({ type: "editGroup", groupId: 1, name: "Wolves" });
  expect(engine.snapshot().roster!.groups[0]).toMatchObject({ name: "Wolves", memberIds: [2, 3] });
});

test("An identity edit records the saved name, provenance and choice together, so a later template name cannot change its replay", async () => {
  const engine = new RecordingEncounterEngine(encounterState([
    encounterEntity(0, { displayName: undefined }), encounterEntity(1, { templateId: 100, displayName: undefined }),
  ]));
  const start = engine.snapshot();
  const send = async (...commands: RosterRequest[]) => (await engine.dispatch(encounterRequest(commands.map(command =>
    ({ type: "roster", values: { expectedVersion: engine.snapshot().version, command } }))), gm)).appliedEvents;
  const operations = [
    await send({ type: "identity", instanceId: 0, name: " Chest ", icon: "chest" }),
    await send({ type: "identity", instanceId: 0, disguised: false }),
    await send({ type: "identity", instanceId: 0, disguised: true, icon: null }, { type: "edit", instanceId: 0, privateLabel: "West alcove" }),
    await send({ type: "identity", instanceId: 0, name: null }),
  ];
  expect(operations.map(events => events[0])).toEqual([
    { displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: "chest" } },
    { displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: false, icon: "chest" } },
    { displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true } },
    { displayName: "Template 100 1", displayNameSource: "automatic", publicIdentity: null },
  ].map(saved => ({ type: "rosterChange", values: { type: "identity", instanceId: 0, ...saved } })));
  for (const event of operations.flat()) DnD5eEventProcessor.applyEvent(start, event);
  expect(start.entityStates).toEqual(engine.snapshot().entityStates);
});

test("An identity edit that does not fit its combatant, comes from a player or is stale changes nothing", async () => {
  const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0, { displayName: undefined }), encounterEntity(1)]));
  const before = engine.snapshot();
  const attempt = (command: RosterRequest, user = gm, expectedVersion = before.version) =>
    engine.dispatch(encounterRequest([{ type: "roster", values: { expectedVersion, command } }]), user);
  await expect(attempt({ type: "identity", instanceId: 0, disguised: true })).rejects.toThrow("does not fit");
  await expect(attempt({ type: "identity", instanceId: 9, name: "Chest" })).rejects.toThrow("does not fit");
  await expect(attempt({ type: "identity", instanceId: 0, name: "Chest" }, player)).rejects.toThrow();
  await expect(attempt({ type: "identity", instanceId: 0, name: "Chest" }, gm, before.version + 1)).rejects.toThrow("Refresh the roster");
  expect(engine.snapshot()).toEqual(before);
});
