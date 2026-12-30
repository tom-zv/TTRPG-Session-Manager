import { expect, test } from "vitest";
import type { CombatEventRecord, CombatEventSource } from "shared/DTO/combatStats.js";
import { rosterState } from "./combat/rosterReplay.js";
import type { ResolvedRosterChange } from "./combat/rosterRequest.js";
import type { Affiliation, TurnGroup } from "./combat/rosterTypes.js";
import { aggregateCombatEvents, computeAttributionSummary, deriveCombatEventsFromStep, sumBySide } from "./combatEvents.js";
import type { DnD5eEncounterState } from "./encounter.js";
import { DnD5eEventProcessor } from "./events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "./events/types.js";
import { entity, state, withExtraTurn } from "./testSupport.js";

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

test("A hit is numbered by the turn being played, with a shared turn and an extra turn counted once each", () => {
  const board = rosterState(state(4));
  board.roster.groups = [{ id: 1, name: "Pair", memberIds: [0, 1], rollerId: 0, initiative: 20, initiativeEntered: true }];
  const doubled = withExtraTurn(board, 0, 17.5);
  const turnOf = (currentTurn: number, position?: "extra:0") => {
    const before = structuredClone({ ...doubled, currentTurn });
    if (position) before.roster.schedule.occurrence = { id: 1, position, reached: 17.5 };
    return derive(before, { type: "damage", values: { targetId: 3, amount: 1 } })[0].turnIndex;
  };

  // Turns: the pair, combatant 2, the extra turn of combatant 0, combatant 3.
  expect([turnOf(0), turnOf(1), turnOf(2), turnOf(0, "extra:0"), turnOf(3)]).toEqual([0, 0, 1, 2, 3]);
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

test("A temporary HP correction counts for nobody, up or down, and the grants around it still count", () => {
  const rows = derive(state(1),
    { type: "setTempHp", values: { targetId: 0, tempHp: 4, source: aria } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 10, correction: true } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 6, correction: true } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 8 } },
  );
  expect(rows).toMatchObject([
    { eventType: "temp_hp", rawAmount: 4, effectiveAmount: 4, sourceKind: "combatant" },
    { eventType: "temp_hp", rawAmount: 8, effectiveAmount: 2, sourceKind: "unknown" },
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

test("a death without damage is a finishing blow only for the killer its event names", () => {
  const before = state(2, { entityStates: [entity(), entity({ instanceId: 1, templateId: 101 })] });
  const blows = (rows: CombatEventRecord[]) => aggregateCombatEvents(rows, "encounter").map(row => [row.name, row.finishingBlows, row.damageDealt, row.deaths]);
  const named = derive(before, { type: "setCurrentHp", values: { targetId: 1, hp: 0, source: aria } });
  expect(named).toMatchObject([{ eventType: "killed", sourceName: "Aria", rawAmount: 0, effectiveAmount: 0 }]);
  expect(blows(named)).toEqual([["Goblin", 0, 0, 1], ["Aria", 1, 0, 0]]);
  // A death by a direct change that a GM credited later counts as it always did.
  const plain = derive(before, { type: "setCurrentHp", values: { targetId: 1, hp: 0 } });
  const { sourceKind, sourceInstanceId, sourceEntityId, sourceName, sourceRole, sourceSide, sourceGroup } = named[0];
  expect(blows(plain.map(row => ({ ...row, sourceKind, sourceInstanceId, sourceEntityId, sourceName, sourceRole, sourceSide, sourceGroup }))))
    .toEqual([["Goblin", 0, 0, 1], ["Aria", 0, 0, 0]]);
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
  expect(stats.get("party:inst:0")).toMatchObject({
    damageDealt: 10, overkillDamage: 2, biggestHit: 10, hitsLanded: 1, finishingBlows: 1,
    healingDone: 10, overhealing: 4, tempHpGranted: 2, revivesGiven: 1, damageTaken: 1,
  });
  expect(stats.get("enemy:inst:1")).toMatchObject({ damageTaken: 10, hitsTaken: 1, deaths: 1 });
  expect(stats.get("enemy:inst:2")).toMatchObject({
    timesDowned: 2, deaths: 1, deathSavesPassed: 1, deathSavesFailed: 3, tempHpAbsorbed: 2, healingReceived: 10,
  });
  expect(stats.get("enemy:inst:3")).toMatchObject({ deaths: 1 });
  expect(computeAttributionSummary(rows)).toEqual({
    totalDamageEvents: 3, attributedDamageEvents: 1, environmentDamageEvents: 1,
    unattributedDamageEvents: 1, coveragePercent: 2 / 3 * 100,
  });
  expect(computeAttributionSummary([voided]).coveragePercent).toBe(100);
});

test("Campaign rollups merge copies of a template once per encounter, and never join combatants by name alone", () => {
  const first = derive(state(2),
    { type: "damage", values: { targetId: 1, amount: 2, source: aria } },
    { type: "damage", values: { targetId: 1, amount: 3, source: aria } },
  );
  const second = derive(state(2, {
    id: 42,
    entityStates: [entity({ templateId: 101 }), entity({ instanceId: 1 })],
  }), { type: "damage", values: { targetId: 0, amount: 4, source: { kind: "combatant", instanceId: 1 } } });
  const aria100 = { key: "party:ent:100", instanceId: null, entityId: 100, damageDealt: 9, biggestHit: 4, encountersParticipated: 2 };
  expect(aggregateCombatEvents([...first, ...second], "campaign")).toMatchObject([
    { key: "enemy:ent:101", instanceId: null, damageTaken: 9, encountersParticipated: 2 }, aria100,
  ]);
  // From before sides were kept, with the templates gone: two goblins in one fight and one in another.
  const legacy = [...first, { ...first[0], targetInstanceId: 5 }, ...second]
    .map(row => ({ ...row, targetEntityId: null, targetSide: null, sourceSide: null }));
  expect(aggregateCombatEvents(legacy, "campaign").filter(row => row.damageTaken)
    .map(row => [row.side, row.name, row.damageTaken, row.encountersParticipated])).toEqual([
    ["unknown", "Goblin", 5, 1], ["unknown", "Goblin", 2, 1], ["unknown", "Goblin", 4, 1],
  ]);
});

test("An actor whose role or side changed keeps each contribution on the side recorded for it", () => {
  const fight = (id: number, templateId: number, affiliation: Affiliation, amount: number) => derive(state(2, {
    id, entityStates: [entity({ templateId, affiliation }), entity({ instanceId: 1, templateId: 101, affiliation: "enemy" })],
  }), { type: "damage", values: { targetId: 1, amount, source: aria } });
  const hale = (rows: CombatEventRecord[]) => rows.map(row => ({ ...row, sourceEntityId: 100, sourceName: "Hale" }));
  const rows = [
    ...hale(fight(41, 103, "ally", 3)), ...hale(fight(42, 103, "enemy", 4)), ...hale(fight(43, 103, "ally", 2)),
    // An NPC once, a PC now. A PC outside the party is an enemy by default, which says nothing.
    ...fight(44, 100, "enemy", 5),
    // From before sides were kept. The role alone does not say who an NPC fought for.
    ...hale(fight(45, 103, "ally", 6)).map(row => ({ ...row, sourceSide: null, targetSide: null })),
  ];
  const stats = aggregateCombatEvents(rows, "campaign");
  expect(stats.filter(row => row.entityId === 100).map(row => [row.key, row.damageDealt, row.encountersParticipated])).toEqual([
    ["ally:ent:100", 5, 2], ["enemy:ent:100", 4, 1], ["party:ent:100", 5, 1], ["unknown:ent:100", 6, 1],
  ]);
  expect(sumBySide(stats)).toMatchObject({
    ally: { damageDealt: 5 }, enemy: { damageDealt: 4, damageTaken: 14 }, party: { damageDealt: 5 },
    unknown: { damageDealt: 6, damageTaken: 6 }, neutral: { damageDealt: 0 },
  });
});

// Aria 0, goblins 1 to 3, a bandit 4 and a guard 5.
const patrol = (...groups: (Partial<TurnGroup> & Pick<TurnGroup, "id" | "memberIds">)[]) => rosterState(state(6, {
  entityStates: [100, 101, 101, 101, 103, 102].map((templateId, instanceId) =>
    entity({ instanceId, templateId, affiliation: templateId === 100 ? "party" : "enemy" })),
  roster: {
    version: 1, nextGroupId: 9, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
    groups: groups.map(group => ({ name: "Patrol", rollerId: group.memberIds[0], initiative: 0, initiativeEntered: true, ...group })),
  },
}));
const hit = (targetId: number, amount: number, source?: CombatEventSource): DnD5eEncounterEvent =>
  ({ type: "damage", values: { targetId, amount, source } });
const by = (instanceId: number): CombatEventSource => ({ kind: "combatant", instanceId });

test("Copies of one template pool their hits once, with known members and an undivided remainder", () => {
  const rows = derive(patrol({ id: 1, memberIds: [1, 2, 3] }),
    hit(0, 5, { kind: "group", groupId: 1 }), hit(0, 3, by(2)), hit(2, 4, aria), hit(0, 1, by(4)),
  );
  expect(rows[0]).toMatchObject({ sourceKind: "group", sourceInstanceId: null, sourceEntityId: 101, sourceName: "Patrol", sourceSide: "enemy", actor: null });
  expect(rows[1]).toMatchObject({
    sourceKind: "group", sourceInstanceId: 2, sourceName: "Goblin", actor: { instanceId: 2, side: "enemy" },
    sourceGroup: { id: 1, templateId: 101, memberIds: [1, 2, 3], pooled: true },
  });
  const stats = aggregateCombatEvents(rows, "encounter");
  expect(stats.map(row => [row.key, row.damageDealt, row.damageTaken])).toEqual([
    ["party:inst:0", 4, 9], ["enemy:group:1", 8, 4], ["enemy:inst:4", 1, 0],
  ]);
  expect(stats[1]).toMatchObject({ groupId: 1, name: "Patrol", hitsLanded: 2, biggestHit: 5, members: [
    { instanceId: 2, damageDealt: 3, damageTaken: 4 }, { instanceId: null, name: "Member unknown", damageDealt: 5 },
  ] });
  expect(sumBySide(stats).enemy).toMatchObject({ damageDealt: 9, damageTaken: 4 });
  expect(computeAttributionSummary(rows)).toMatchObject({ attributedDamageEvents: 4, coveragePercent: 100 });
  // Across fights the pool is its creature. Each hit still counts once.
  expect(aggregateCombatEvents(rows, "campaign").find(row => row.entityId === 101)).toMatchObject({ name: "Goblin", damageDealt: 8 });
});

test("A mixed group keeps individual credit unless the GM pools it, and never swallows a PC", () => {
  const source: CombatEventSource = { kind: "group", groupId: 1 };
  const mixed = (credit?: TurnGroup["credit"]) => derive(patrol({ id: 1, memberIds: [0, 1, 4], credit }),
    hit(5, 1, source), hit(5, 2, by(1)), hit(5, 3, by(0)));
  expect(mixed().map(row => [row.sourceKind, row.sourceInstanceId])).toEqual([["unknown", null], ["combatant", 1], ["combatant", 0]]);
  expect(mixed()[1].sourceGroup).toMatchObject({ id: 1, pooled: false, memberIds: [0, 1, 4] });
  expect(mixed("pooled").map(row => [row.sourceKind, row.sourceInstanceId, row.sourceRole, row.sourceEntityId]))
    .toEqual([["group", null, null, null], ["group", 1, "creature", 101], ["combatant", 0, "pc", 100]]);
  expect(aggregateCombatEvents(mixed("pooled"), "encounter").filter(row => row.damageDealt)
    .map(row => [row.key, row.role, row.damageDealt])).toEqual([["enemy:group:1", null, 3], ["party:inst:0", "pc", 3]]);
  const alike = derive(patrol({ id: 1, memberIds: [1, 2], credit: "individual" }), hit(0, 1, source), hit(0, 2, by(1)));
  expect(alike.map(row => row.sourceKind)).toEqual(["unknown", "combatant"]);
});

test("A shared name or initiative makes no pool, and two groups of one name stay apart", () => {
  const rows = derive(patrol({ id: 1, memberIds: [1] }, { id: 2, memberIds: [2] }), hit(0, 1, by(1)), hit(0, 2, by(2)), hit(0, 3, by(3)));
  expect(aggregateCombatEvents(rows, "encounter").map(row => [row.key, row.name, row.damageDealt])).toEqual([
    ["party:inst:0", "Aria", 0], ["enemy:group:1", "Patrol", 1], ["enemy:group:2", "Patrol", 2], ["enemy:inst:3", "Goblin", 3],
  ]);
});

test("Later renaming, splitting and leaving do not change what was recorded", () => {
  const change = (values: ResolvedRosterChange): DnD5eEncounterEvent => ({ type: "rosterChange", values });
  const rows = derive(patrol({ id: 1, memberIds: [1, 2, 3] }),
    hit(0, 1, by(1)),
    change({ type: "editGroup", groupId: 1, name: "Raiders" }), hit(0, 1, { kind: "group", groupId: 1 }),
    change({ type: "split", memberIds: [1] }), hit(0, 1, by(1)),
    { type: "removeEntity", values: { instanceId: 2 } }, hit(0, 1, by(3)),
  );
  expect(rows.map(row => [row.sourceKind, row.sourceGroup?.name, row.sourceGroup?.memberIds])).toEqual([
    ["group", "Patrol", [1, 2, 3]], ["group", "Raiders", [1, 2, 3]], ["combatant", undefined, undefined], ["group", "Raiders", [3]],
  ]);
});

test("A player needs control of every member to credit a group nobody named", () => {
  const profiles = new Map([...context.profilesByTemplateId].map(([id, profile]) => [id, { ...profile, controllerUserIds: id === 101 ? [9] : [] }]));
  const before = patrol({ id: 1, memberIds: [1, 2] }, { id: 2, memberIds: [4, 5], credit: "pooled" });
  const after = structuredClone(before);
  after.entityStates[0].currentHp -= 1;
  const credit = (source: CombatEventSource) => deriveCombatEventsFromStep(before, after, hit(0, 1, source),
    { ...context, profilesByTemplateId: profiles, recordedBy: { userId: 9, isGm: false } })[0];
  expect(credit({ kind: "group", groupId: 1 })).toMatchObject({ sourceKind: "group" });
  expect(credit({ kind: "group", groupId: 2 })).toMatchObject({ sourceKind: "unknown", sourceGroup: null });
  // Named but not theirs: the attacker is known, the credit is not.
  expect(credit(by(4))).toMatchObject({ sourceKind: "unknown", sourceName: null, actor: { instanceId: 4, name: "Bandit" } });
});
