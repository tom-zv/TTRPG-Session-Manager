import { expect, test } from "vitest";
import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import { aggregateCombatEvents, computeAttributionSummary, deriveCombatEventsFromStep } from "./combatEvents.js";
import type { DnD5eEncounterState } from "./encounter.js";
import { DnD5eEventProcessor } from "./events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "./events/types.js";
import { entity, state } from "./testSupport.js";

const context: Parameters<typeof deriveCombatEventsFromStep>[3] = {
  campaignId: 4,
  operationVersion: 7,
  recordedBy: { userId: 9, isGm: true },
  profilesByTemplateId: new Map([
    [100, { name: "Aria", role: "pc" }],
    [101, { name: "Goblin", role: "creature" }],
    [102, { name: "Guard", role: "npc", settings: { combat: { deathSaves: true } } }],
    [103, { name: "Bandit", role: "npc" }],
  ]),
};
const aria = { kind: "combatant", instanceId: 0 } as const;

function derive(before: DnD5eEncounterState, ...events: DnD5eEncounterEvent[]): CombatEventRecord[] {
  let previous = before;
  return events.flatMap(event => {
    const after = structuredClone(previous);
    DnD5eEventProcessor.applyEvent(after, event);
    const rows = deriveCombatEventsFromStep(previous, after, event, context);
    previous = after;
    return rows;
  }).map((row, index) => ({ ...row, id: index + 1, createdAt: "2026-01-01T00:00:00Z", isVoided: false }));
}

test("A lethal hit records the HP breakdown and snapshots the combatants and turn", () => {
  const before = state(2, {
    currentRound: 3,
    currentTurn: 1,
    entityStates: [
      entity({ displayName: "Aria the Fighter" }),
      entity({ instanceId: 1, templateId: 101, tempHp: 2 }),
    ],
  });
  const rows = derive(before, { type: "damage", values: { targetId: 1, amount: 14, source: aria } });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    encounterId: before.id, campaignId: 4, operationVersion: 7, recordedByUserId: 9, roundNum: 3, turnIndex: 1,
    eventType: "damage",
    sourceKind: "combatant", sourceInstanceId: 0, sourceEntityId: 100, sourceName: "Aria the Fighter", sourceRole: "pc",
    targetInstanceId: 1, targetEntityId: 101, targetName: "Goblin", targetRole: "creature",
    rawAmount: 14, tempHpAbsorbed: 2, effectiveAmount: 10, overkillAmount: 2, causedDown: false, causedKill: true,
  });
});

test.each([
  { target: 0, downed: true },
  { target: 2, downed: true },
  { target: 3, downed: false },
])("Death-save eligibility determines whether combatant $target is downed or killed by a hit", ({ target, downed }) => {
  const rows = derive(state(4),
    { type: "damage", values: { targetId: target, amount: 10, source: { kind: "environment" } } },
    { type: "damage", values: { targetId: target, amount: 3 } },
  );
  expect(rows).toMatchObject([
    { sourceKind: "environment", causedDown: downed, causedKill: !downed },
    { sourceKind: "unknown", sourceInstanceId: null, causedDown: false, causedKill: false, effectiveAmount: 0, overkillAmount: 3 },
  ]);
});

test("Healing from zero records one revival and only credits HP actually restored", () => {
  const before = state(2, { entityStates: [entity(), entity({ instanceId: 1, templateId: 101, currentHp: 0 })] });
  const rows = derive(before,
    { type: "heal", values: { targetId: 1, amount: 14, source: aria } },
    { type: "heal", values: { targetId: 1, amount: 3, source: { kind: "combatant", instanceId: 20 } } },
  );
  expect(rows).toMatchObject([
    { eventType: "heal", sourceInstanceId: 0, targetInstanceId: 1, rawAmount: 14, effectiveAmount: 10, overkillAmount: 4 },
    { eventType: "revived", sourceInstanceId: 0, targetInstanceId: 1 },
    { eventType: "heal", sourceKind: "unknown", sourceInstanceId: null, sourceEntityId: null, sourceName: null, sourceRole: null, effectiveAmount: 0, overkillAmount: 3 },
  ]);
});

test("Temporary HP only grants credit for the increase", () => {
  const rows = derive(state(1),
    { type: "setTempHp", values: { targetId: 0, tempHp: 2 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 5, source: aria } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 5 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 1 } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 0 } },
  );
  expect(rows).toMatchObject([
    { eventType: "temp_hp", rawAmount: 2, effectiveAmount: 2, sourceKind: "unknown" },
    { eventType: "temp_hp", rawAmount: 5, effectiveAmount: 3, sourceKind: "combatant" },
  ]);
});

test("Direct HP edits record zero-HP transitions without adding damage or healing", () => {
  const rows = derive(state(2),
    { type: "setCurrentHp", values: { targetId: 0, hp: 5 } },
    { type: "setHp", values: { targetId: 0, hp: 0 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 3 } },
    { type: "setCurrentHp", values: { targetId: 1, hp: 0 } },
    { type: "setHp", values: { targetId: 1, hp: 2 } },
  );
  expect(rows.map(({ eventType, sourceKind }) => [eventType, sourceKind])).toEqual([
    ["downed", "unknown"], ["revived", "unknown"], ["killed", "unknown"], ["revived", "unknown"],
  ]);
});

test.each(["setup", "ended"] as const)("HP and death-save changes in %s produce no combat rows", phase => {
  expect(derive(state(1, { phase }),
    { type: "damage", values: { targetId: 0, amount: 10, source: aria } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 3 } },
    { type: "heal", values: { targetId: 0, amount: 2 } },
  )).toEqual([]);
});

test("Death saves count individual increases, and only crossing three failures records a death", () => {
  const before = state(1, { entityStates: [entity({ currentHp: 0 })] });
  const rows = derive(before,
    { type: "setDeathSaves", values: { targetId: 0, successes: 2, failures: 2 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 3 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 3 } },
    { type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 0 } },
  );
  expect(rows.map(({ eventType, deathSaveOutcome }) => [eventType, deathSaveOutcome])).toEqual([
    ["death_save", "success"], ["death_save", "success"], ["death_save", "failure"],
    ["death_save", "failure"], ["death_save", "failure"], ["killed", null],
  ]);
});

test("Burial and restoration at zero leave the log alone, and restoring with HP records one revival", () => {
  const rows = derive(state(1),
    { type: "moveToGrave", values: { targetId: 0 } },
    { type: "restoreFromGrave", values: { targetId: 0, hp: 0 } },
    { type: "moveToGrave", values: { targetId: 0 } },
    { type: "restoreFromGrave", values: { targetId: 0, hp: 2 } },
    { type: "restoreFromGrave", values: { targetId: 0, hp: 2 } },
  );
  expect(rows).toMatchObject([{ eventType: "revived", sourceKind: "unknown" }]);
});

test("Encounter rollups count each down and death once and exclude voided rows", () => {
  const before = state(5);
  before.entityStates[4].templateId = 101;
  const rows = derive(before,
    { type: "damage", values: { targetId: 1, amount: 12, source: aria } },
    { type: "setTempHp", values: { targetId: 2, tempHp: 2, source: aria } },
    { type: "damage", values: { targetId: 2, amount: 12, source: { kind: "environment" } } },
    { type: "setDeathSaves", values: { targetId: 2, successes: 1, failures: 3 } },
    { type: "heal", values: { targetId: 2, amount: 14, source: aria } },
    { type: "setHp", values: { targetId: 2, hp: 0 } },
    { type: "setCurrentHp", values: { targetId: 3, hp: 0 } },
    { type: "damage", values: { targetId: 0, amount: 1 } },
    { type: "damage", values: { targetId: 4, amount: 99, source: aria } },
  );
  const voided = rows.at(-1);
  if (!voided) throw new Error("Expected a damage row to void");
  voided.isVoided = true;
  const stats = new Map(aggregateCombatEvents(rows, "encounter").map(row => [row.key, row]));
  expect(stats.size).toBe(4);
  expect(stats.get("inst:0")).toMatchObject({
    damageDealt: 10, overkillDamage: 2, biggestHit: 10, hitsLanded: 1, finishingBlows: 1,
    healingDone: 10, overhealing: 4, tempHpGranted: 2, revivesGiven: 1, damageTaken: 1,
  });
  expect(stats.get("inst:1")).toMatchObject({ damageTaken: 10, hitsTaken: 1, deaths: 1 });
  expect(stats.get("inst:2")).toMatchObject({
    timesDowned: 2, deaths: 1, deathSavesPassed: 1, deathSavesFailed: 3, tempHpAbsorbed: 2, healingReceived: 10,
  });
  expect(stats.get("inst:3")).toMatchObject({ deaths: 1 });
  expect(computeAttributionSummary(rows)).toEqual({
    totalDamageEvents: 3, attributedDamageEvents: 1, environmentDamageEvents: 1,
    unattributedDamageEvents: 1, coveragePercent: 2 / 3 * 100,
  });
  expect(computeAttributionSummary([voided]).coveragePercent).toBe(100);
});

test("Campaign rollups merge copies, count each encounter once, and keep a name fallback for deleted templates", () => {
  const first = derive(state(2),
    { type: "damage", values: { targetId: 1, amount: 2, source: aria } },
    { type: "damage", values: { targetId: 1, amount: 3, source: aria } },
  );
  const second = derive(state(2, {
    id: 42,
    entityStates: [entity({ templateId: 101 }), entity({ instanceId: 1 })],
  }), { type: "damage", values: { targetId: 0, amount: 4, source: { kind: "combatant", instanceId: 1 } } });
  const rows = [...first, ...second].map(row => ({ ...row, targetEntityId: null }));
  expect(aggregateCombatEvents(rows, "campaign")).toMatchObject([
    { key: "name:Goblin", instanceId: null, entityId: null, damageTaken: 9, encountersParticipated: 2 },
    { key: "ent:100", instanceId: null, entityId: 100, damageDealt: 9, biggestHit: 4, encountersParticipated: 2 },
  ]);
});

test("A role filter credits each contribution to the side its recorded role was on", () => {
  const asNpc = derive(state(2, {
    entityStates: [entity({ templateId: 103 }), entity({ instanceId: 1, templateId: 101 })],
  }), { type: "damage", values: { targetId: 1, amount: 3, source: aria } });
  const asPc = derive(state(2, { id: 43 }), { type: "damage", values: { targetId: 1, amount: 5, source: aria } });
  // The same template (100) was an NPC in the first encounter and a player character in the second.
  const rows = [
    ...asNpc.map(row => ({ ...row, sourceEntityId: 100, sourceName: "Aria" })),
    ...asPc,
  ];
  const party = aggregateCombatEvents(rows, "campaign", { includeRole: role => role === "pc" });
  const enemies = aggregateCombatEvents(rows, "campaign", { includeRole: role => role !== "pc" });

  expect(party).toMatchObject([{ key: "ent:100", role: "pc", damageDealt: 5, encountersParticipated: 1 }]);
  expect(party.some(row => row.damageTaken > 0)).toBe(false);
  expect(new Map(enemies.map(row => [row.key, row]))).toEqual(new Map([
    ["ent:100", expect.objectContaining({ role: "npc", damageDealt: 3, encountersParticipated: 1 })],
    ["ent:101", expect.objectContaining({ damageTaken: 8, encountersParticipated: 2 })],
  ]));
});
