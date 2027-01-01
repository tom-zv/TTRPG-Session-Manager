import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { rosterState } from "../combat/rosterReplay.js";
import { scheduledSuccessor } from "../combat/turnSlots.js";
import { replayRosterChange } from "../combat/rosterReplay.js";
import { advanceTurn, currentSlot, turnToken } from "../combat/turnSlots.js";
import { hasControlledCombatant, isVisibleTo, mayAdjustHp, mayRunEntity } from "../view.js";
import { expect, test } from 'vitest';
import fc from 'fast-check';
import type { PcConditionId } from "shared/DTO/pcSheets/types.js";
import { DnD5eEventProcessor } from './EventProcessor.js';
import type { DnD5eEncounterEvent, EntityEvent } from './types.js';
import { isStable } from "../entity.js";
import { openingPartyPcs } from './modules/global.js';
import { add, bury, damage, entity, reactionMark, reactionSpent, state } from '../testSupport.js';

const apply = DnD5eEventProcessor.applyEvent;
const assertFreshId = (history: Set<number>, id: number) => expect(history.has(id)).toBe(false);
const assertSorted = (s: ReturnType<typeof state>, previous: number[]) => {
  const rank = new Map(previous.map((id, index) => [id, index]));
  const expected = s.entityStates.filter(e => !e.inGrave).sort((a, b) =>
    b.initiative - a.initiative ||
    (rank.get(a.instanceId) ?? previous.length) - (rank.get(b.instanceId) ?? previous.length) ||
    a.instanceId - b.instanceId);
  expect(s.initiativeOrder).toEqual(expected.map(e => e.instanceId));
};
const actor = (s: ReturnType<typeof state>) => s.initiativeOrder[s.currentTurn];

test("Damage consumes temporary HP before current HP and stops current HP at zero.", () => {
  for (const [amount, hp, temp] of [[2, 10, 3], [5, 10, 0], [8, 7, 0], [99, 0, 0]]) {
    const s = state(1); s.entityStates[0].tempHp = 5;
    apply(s, damage(0, amount));
    expect(s.entityStates[0]).toMatchObject({ currentHp: hp, tempHp: temp, inGrave: false });
  }
});

test("Healing stops at maximum HP without consuming temporary HP.", () => {
  for (const [amount, hp] of [[2, 6], [6, 10], [100, 10]]) {
    const s = state(1); Object.assign(s.entityStates[0], { currentHp: 4, tempHp: 3 });
    apply(s, { type: 'heal', values: { targetId: 0, amount } });
    expect(s.entityStates[0]).toMatchObject({ currentHp: hp, maxHp: 10, tempHp: 3 });
  }
});

test("Absolute HP edits keep current and maximum HP consistent.", () => {
  for (const [type, hp, maxHp] of [['setHp', 4, 4], ['setHp', 15, 15], ['setCurrentHp', 4, 10], ['setCurrentHp', 15, 10]] as const) {
    const s = state(1); apply(s, { type, values: { targetId: 0, hp } });
    expect(s.entityStates[0]).toMatchObject({ currentHp: Math.min(hp, maxHp), maxHp });
  }
});

test("Recovering from zero HP clears both death-save counters through every HP assignment event.", () => {
  for (const type of ['heal', 'setHp', 'setCurrentHp'] as const) {
    for (const [before, after, saves] of [[0, 1, 0], [0, 0, 2], [1, 3, 2]]) {
      const s = state(1); Object.assign(s.entityStates[0], { currentHp: before, deathSaveSuccesses: 2, deathSaveFailures: 2 });
      const event: DnD5eEncounterEvent = type === 'heal'
        ? { type, values: { targetId: 0, amount: after - before } }
        : { type, values: { targetId: 0, hp: after } };
      apply(s, event);
      expect(s.entityStates[0]).toMatchObject({ currentHp: after, deathSaveSuccesses: saves, deathSaveFailures: saves });
    }
  }
});

test("Damage preserves death-save counters when it reaches zero or hits an entity already at zero.", () => {
  for (const currentHp of [0, 5]) {
    const s = state(1); Object.assign(s.entityStates[0], { currentHp, deathSaveSuccesses: 2, deathSaveFailures: 1 });
    apply(s, damage(0, 5));
    expect(s.entityStates[0]).toMatchObject({ currentHp: 0, deathSaveSuccesses: 2, deathSaveFailures: 1, inGrave: false });
  }
});

test("Stability clears both counters without waking the target, and damage ends it even through temporary HP.", () => {
  for (const legacy of [false, true]) {
    const s = normalize(state(1, { entityStates: [entity({ currentHp: 0, deathSaveSuccesses: legacy ? 3 : 2, deathSaveFailures: 2 })] }));
    if (!legacy) apply(s, { type: "stabilize", values: { targetId: 0 } });
    expect(s.entityStates[0]).toMatchObject(legacy
      ? { deathSaveSuccesses: 3, deathSaveFailures: 2 }
      : { stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 });
    apply(s, { type: "setTempHp", values: { targetId: 0, tempHp: 4 } });
    apply(s, damage(0, 0));
    expect(isStable(s.entityStates[0])).toBe(true);
    apply(s, damage(0, 2));
    expect(isStable(s.entityStates[0])).toBe(false);
    expect(s.entityStates[0]).toMatchObject({ currentHp: 0, tempHp: 2, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  }
});

test("Restoring a stable combatant from the Grave at zero HP preserves stability.", () => {
  const s = normalize(state(1, { entityStates: [entity({ currentHp: 0, stable: true })] }));
  apply(s, bury(0));
  apply(s, { type: "restoreFromGrave", values: { targetId: 0, hp: 0 } });
  expect(s.entityStates[0]).toMatchObject({ stable: true, inGrave: false, currentHp: 0 });
});

test("Corrections, recovery and reseeding cannot leave a stale Stable flag for the next fall.", () => {
  const events: DnD5eEncounterEvent[] = [
    { type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 1 } },
    { type: "heal", values: { targetId: 0, amount: 1 } },
    { type: "setCurrentHp", values: { targetId: 0, hp: 5 } },
    { type: "restoreFromGrave", values: { targetId: 0, hp: 1 } },
    { type: "seedPcVitals", values: { targetId: 0, carryRevision: 3 } },
    { type: "resetEncounter", values: {} },
  ];
  for (const event of events) {
    const s = normalize(state(1, { entityStates: [entity({ currentHp: 0, stable: true })] }));
    if (event.type === "restoreFromGrave") apply(s, bury(0));
    apply(s, event);
    apply(s, { type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    expect(isStable(s.entityStates[0])).toBe(false);
  }
});

test("Setting temporary HP replaces the previous value, even with a smaller value or zero.", () => {
  const s = state(1);
  for (const tempHp of [10, 4, 0]) {
    apply(s, { type: 'setTempHp', values: { targetId: 0, tempHp } });
    expect(s.entityStates[0].tempHp).toBe(tempHp);
  }
});

test("Burial preserves identity and combat data, removes initiative membership, and does nothing when repeated.", () => {
  const s = normalize(state());
  Object.assign(s.entityStates[0], { displayName: 'Goblin 1', hidden: true, currentHp: 0, tempHp: 4,
    deathSaveFailures: 3, lastStart: 4, isConcentrating: true,
    conditions: [{ name: 'poisoned', duration: null, startedOnRound: 1 }] });
  const before = structuredClone(s.entityStates[0]);
  apply(s, bury(0));
  expect(s.entityStates[0]).toEqual({ ...before, inGrave: true });
  expect(s.initiativeOrder).toEqual([1, 2]);
  const once = structuredClone(s); apply(s, bury(0)); expect(s).toEqual(once);
});

test("What buried a member stays with it until a Restore or a Reset, and a second burial does not rewrite it.", () => {
  const burial = { version: 4, round: 2, automatic: true };
  const leaving: DnD5eEncounterEvent[] = [{ type: "restoreFromGrave", values: { targetId: 0, hp: 1 } }, { type: "resetEncounter", values: {} }];
  for (const leave of leaving) {
    const s = state();
    apply(s, { type: "moveToGrave", values: { targetId: 0, burial } });
    apply(s, { type: "moveToGrave", values: { targetId: 0, burial: { version: 9, automatic: false } } });
    expect(s.entityStates[0].burial).toEqual(burial);
    apply(s, leave);
    expect(s.entityStates[0]).not.toHaveProperty("burial");
  }
});

test("Restoring at zero HP preserves death saves and rejoins initiative, and restoring an unburied entity changes nothing.", () => {
  const s = state(); apply(s, bury(0));
  Object.assign(s.entityStates[0], { currentHp: 0, deathSaveSuccesses: 2, deathSaveFailures: 3 });
  apply(s, { type: 'restoreFromGrave', values: { targetId: 0, hp: 0 } });
  expect(s.entityStates[0]).toMatchObject({ currentHp: 0, inGrave: false, deathSaveSuccesses: 2, deathSaveFailures: 3 });
  expect(s.initiativeOrder).toEqual([0, 1, 2]);
  const once = structuredClone(s);
  apply(s, { type: 'restoreFromGrave', values: { targetId: 0, hp: 7 } }); expect(s).toEqual(once);
});

test("Restoring above zero clears death saves and stops at the maximum.", () => {
  for (const hp of [3, 15]) {
    const s = state(1); apply(s, bury(0));
    Object.assign(s.entityStates[0], { currentHp: 0, deathSaveSuccesses: 2, deathSaveFailures: 3 });
    apply(s, { type: 'restoreFromGrave', values: { targetId: 0, hp } });
    expect(s.entityStates[0]).toMatchObject({ currentHp: Math.min(hp, 10), maxHp: 10, deathSaveSuccesses: 0, deathSaveFailures: 0, inGrave: false });
    expect(s.initiativeOrder).toEqual([0]);
  }
});

test("Healing a buried entity restores HP without restoring initiative membership.", () => {
  const s = state(); apply(s, bury(0)); s.entityStates[0].currentHp = 0;
  apply(s, { type: 'heal', values: { targetId: 0, amount: 5 } });
  expect(s.entityStates[0]).toMatchObject({ currentHp: 5, inGrave: true });
  expect(s.initiativeOrder).toEqual([1, 2]);
});

test("Death-save updates store supplied counters without healing, burial or turn movement.", () => {
  for (const [successes, failures] of [[3, 0], [0, 3], [2, 1]]) {
    const s = state(); s.entityStates[0].currentHp = 0; const before = structuredClone(s);
    apply(s, { type: 'setDeathSaves', values: { targetId: 0, successes, failures } });
    before.entityStates[0].deathSaveSuccesses = successes; before.entityStates[0].deathSaveFailures = failures;
    expect(s).toEqual(before);
  }
});

test("Adding copies consumes the next instance ID, and deleting every earlier copy never permits an ID to be reused.", () => {
  const s = state(0, { nextInstanceId: 8 });
  for (const id of [8, 9, 10]) {
    apply(s, add()); expect(s.entityStates.map(e => e.instanceId)).toEqual([id]);
    expect(s.nextInstanceId).toBe(id + 1);
    apply(s, { type: 'removeEntity', values: { instanceId: id } });
    expect(s.entityStates).toEqual([]); expect(s.nextInstanceId).toBe(id + 1);
  }
});

test("A second copy labels both copies, while removal and later additions never rename surviving copies.", () => {
  const s = state(0); apply(s, add()); expect(s.entityStates[0].displayName).toBeUndefined();
  apply(s, bury(0)); apply(s, add());
  expect(s.entityStates.map(e => e.displayName)).toEqual(['Goblin 1', 'Goblin 2']);
  apply(s, add({ templateId: 8, name: 'Orc' })); expect(s.entityStates[2].displayName).toBeUndefined();
  apply(s, { type: 'removeEntity', values: { instanceId: 0 } }); apply(s, add());
  expect(s.entityStates.map(e => e.displayName)).toEqual(['Goblin 2', undefined, 'Goblin 3']);
  apply(s, { type: 'removeEntity', values: { instanceId: 3 } }); apply(s, add());
  expect(s.entityStates.map(e => [e.instanceId, e.displayName])).toEqual([[1, 'Goblin 2'], [2, undefined], [4, 'Goblin 4']]);
});

test("A new copy starts with clean combat fields and the applied event's HP and visibility, which later visibility edits can change.", () => {
  for (const [currentHp, expectedHp] of [[undefined, 10], [0, 0], [-5, 0], [4, 4], [15, 10]] as const) {
    for (const hidden of [undefined, true]) {
      const s = state(0); apply(s, add({ currentHp, hidden }));
      expect(s.entityStates).toEqual([entity({ instanceId: 0, templateId: 7, initiative: 0, initiativeEntered: false,
        affiliation: "enemy", copyNumber: 1, inReserve: false, currentHp: expectedHp, hidden: hidden === true,
        // The first to come into an empty fight begins its turn.
        lastStart: 1 })]);
      for (const value of [true, false]) {
        apply(s, { type: 'setHidden', values: { targetId: 0, hidden: value } });
        expect(s.entityStates[0].hidden).toBe(value);
      }
    }
  }
});

test("Removing an active or buried copy deletes only that member and retains the instance ID watermark.", () => {
  for (const inGrave of [true, false]) {
    const s = normalize(state()); if (inGrave) apply(s, bury(1));
    const survivors = structuredClone(s.entityStates.filter(e => e.instanceId !== 1));
    apply(s, { type: 'removeEntity', values: { instanceId: 1 } });
    expect(s.entityStates).toEqual(survivors); expect(s.initiativeOrder).toEqual([0, 2]); expect(s.nextInstanceId).toBe(3);
  }
});

test("Rebuilding initiative sorts descending and preserves tie order, including unburied zero-HP entities and excluding buried ones.", () => {
  const s = state(4); s.entityStates[2].currentHp = 0; apply(s, bury(1));
  apply(s, { type: 'setInitiative', values: { targetId: 3, initiative: 20 } });
  expect(s.initiativeOrder).toEqual([0, 3, 2]);
  apply(s, { type: 'setInitiative', values: { targetId: 1, initiative: 99 } });
  expect(s.initiativeOrder).toEqual([0, 3, 2]); expect(s.entityStates[1].initiative).toBe(99);
  apply(s, { type: 'setInitiative', values: { targetId: 0, initiative: -5 } });
  expect(s.initiativeOrder).toEqual([3, 2, 0]);
});

test("Reordering initiative or restoring another entity preserves the current actor and round while combat runs.", () => {
  const s = state(4, { currentTurn: 2, currentRound: 5 }); apply(s, bury(0));
  apply(s, { type: 'setInitiative', values: { targetId: 3, initiative: 100 } });
  expect(s.initiativeOrder).toEqual([3, 1, 2]); expect(actor(s)).toBe(2); expect(s.currentRound).toBe(5);
  apply(s, { type: 'restoreFromGrave', values: { targetId: 0, hp: 1 } });
  expect(s.initiativeOrder).toEqual([3, 0, 1, 2]); expect(actor(s)).toBe(2); expect(s.currentRound).toBe(5);
});

test("Removing or burying the current actor selects the next survivor in the previous order and increments the round only on wrap.", () => {
  for (const type of ['removeEntity', 'moveToGrave'] as const) {
    for (const [turn, next, round] of [[1, 2, 4], [2, 0, 5]]) {
      const s = state(3, { currentTurn: turn, currentRound: 4 });
      apply(s, type === 'removeEntity' ? { type, values: { instanceId: turn } } : bury(turn));
      expect(actor(s)).toBe(next); expect(s.currentRound).toBe(round);
    }
  }
  const s = state(4, { currentTurn: 1 });
  apply(s, { type: 'setInitiative', values: { targetId: 3, initiative: 99 } });
  // Moving a pending combatant above the cursor does not spend its turn.
  apply(s, bury(1)); expect(actor(s)).toBe(3); expect(s.currentRound).toBe(1);
  apply(s, { type: 'nextTurn', values: {} }); expect(actor(s)).toBe(2);
});

test("Emptying initiative resets the turn without advancing the round, and rebuilding outside running keeps turn zero.", () => {
  const s = state(1, { currentRound: 7 }); apply(s, bury(0));
  expect(s.initiativeOrder).toEqual([]); expect(s.currentTurn).toBe(0); expect(s.currentRound).toBe(7);
  apply(s, { type: 'restoreFromGrave', values: { targetId: 0, hp: 0 } });
  expect(actor(s)).toBe(0); expect(s.currentRound).toBe(7);
  for (const phase of ['setup', 'ended'] as const) {
    const other = state(3, { phase, currentTurn: 2, currentRound: 7 });
    apply(other, { type: 'setInitiative', values: { targetId: 2, initiative: 99 } });
    expect(other.currentTurn).toBe(0); expect(other.currentRound).toBe(7);
  }
});

test("Starting prepared combat sorts initiative at round one and turn zero, and ending running combat enters the ended phase.", () => {
  const s = state(3, { phase: 'setup', currentRound: 0 });
  s.entityStates[2].initiative = 99;
  apply(s, { type: 'startCombat', values: {} });
  expect(s).toMatchObject({ phase: 'running', currentRound: 1, currentTurn: 0, initiativeOrder: [2, 0, 1] });
  apply(s, { type: 'nextTurn', values: {} });
  apply(s, { type: 'endCombat', values: {} });
  expect(s).toMatchObject({ phase: 'ended', currentTurn: 1, currentRound: 1 });
});

test("Starting HP offers each deployed party PC once, by the copy Start claims, and skips it entirely if that copy is buried or not on the party's side.", () => {
  const members = [
    entity({ instanceId: 5, templateId: 1, affiliation: 'party' }), entity({ instanceId: 3, templateId: 1, affiliation: 'party' }),
    entity({ instanceId: 1, templateId: 1, affiliation: 'party', inReserve: true }),
    entity({ instanceId: 6, templateId: 2, affiliation: 'party', inReserve: true }),
    entity({ instanceId: 7, templateId: 3, affiliation: 'party', inGrave: true }), entity({ instanceId: 8, templateId: 3, affiliation: 'party' }),
    entity({ instanceId: 9, templateId: 4, affiliation: 'ally' }),
    entity({ instanceId: 10, templateId: 50, affiliation: 'party' }),
  ];
  expect(openingPartyPcs(members, id => id < 50).map(member => member.instanceId)).toEqual([3]);
});

test("Phase commands in the wrong phase leave the entire state unchanged.", () => {
  for (const phase of ['setup', 'running', 'ended'] as const) {
    for (const type of ['startCombat', 'endCombat', 'nextTurn'] as const) {
      if ((type === 'startCombat' && phase === 'setup') || (type !== 'startCombat' && phase === 'running')) continue;
      const s = state(3, { phase, currentTurn: 1 }); const before = structuredClone(s);
      apply(s, { type, values: {} }); expect(s).toEqual(before);
    }
  }
});

test("Advancing a running turn selects the next actor and increments the round on wrap, while an empty order does not advance the round.", () => {
  const s = state(2, { currentRound: 4 });
  apply(s, { type: 'nextTurn', values: {} }); expect(actor(s)).toBe(1); expect(s.currentRound).toBe(4);
  apply(s, { type: 'nextTurn', values: {} }); expect(actor(s)).toBe(0); expect(s.currentRound).toBe(5);
  const empty = state(0, { currentRound: 5 }); apply(empty, { type: 'nextTurn', values: {} });
  expect(empty.currentTurn).toBe(0); expect(empty.currentRound).toBe(5);
});

test("Reset from every phase returns everyone at full HP to setup and clears combat fields while preserving settings, identity, visibility and the instance ID watermark.", () => {
  for (const phase of ['setup', 'running', 'ended'] as const) {
    const s = state(2, { phase, currentRound: 5, nextInstanceId: 9 });
    s.settings = { ...s.settings, automation: { zeroHpTransfer: 'auto' } };
    for (const e of s.entityStates) Object.assign(e, { hidden: true, displayName: `Copy ${e.instanceId}`, group: 2, currentHp: 0,
      tempHp: 4, deathSaveSuccesses: 2, deathSaveFailures: 3, lastStart: 4, isConcentrating: true,
      conditions: [{ name: 'poisoned', duration: 3, startedOnRound: 2 }] });
    apply(s, bury(0)); const before = structuredClone(s);
    apply(s, { type: 'resetEncounter', values: {} });
    expect(s).toEqual({ ...before, phase: 'setup', currentRound: 0, currentTurn: 0, initiativeOrder: [0, 1],
      effects: { ...normalize(state(0)).effects, nextId: before.effects?.nextId },
      roster: { ...before.roster, schedule: { actNext: [], remaining: [] } },
      entityStates: before.entityStates.map(e => ({ ...e, inGrave: false, initiative: 0, initiativeEntered: false, currentHp: 10, tempHp: 0,
        deathSaveSuccesses: 0, deathSaveFailures: 0, lastStart: 0, isConcentrating: false, conditions: [] })) });
  }
});

test("Replay carries explicit lasting effects while assigning the current round to timed effects.", () => {
  const s = state(1, { currentRound: 5 });
  const carry = { id: "poison" as PcConditionId, name: "Poisoned", expiresOn: "long" } as const;
  apply(s, { type: "setConditions", values: { targetId: 0, exhaustion: 2, conditions: [
    { name: "Stunned", duration: 2, startedOnRound: null },
    { name: "Poisoned", duration: null, startedOnRound: null, carry },
  ] } });
  expect(s.entityStates[0]).toMatchObject({ exhaustion: 2, conditions: [
    { name: "Stunned", duration: 2, startedOnRound: 5 },
    { name: "Poisoned", duration: null, startedOnRound: null, carry },
  ] });
  Object.assign(s.entityStates[0], { deathSaveSuccesses: 2, deathSaveFailures: 3 });
  apply(s, { type: "seedPcVitals", values: { targetId: 0, carryRevision: 4 } });
  expect(s.entityStates[0]).toMatchObject({ pcCarryRevision: 4, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  apply(s, { type: "resetEncounter", values: {} });
  expect(s.entityStates[0]).not.toHaveProperty("pcCarryRevision");
  expect(s.entityStates[0]).not.toHaveProperty("exhaustion");
});

test("A reaction mark sets and clears only its target, and only a turn start refreshes the member entering it.", () => {
  const s = normalize(state(3));
  s.entityStates.forEach(member => { member.initiative = 10 - member.instanceId; });
  const board = normalize(s);
  apply(board, reactionMark(board, 1));
  apply(board, reactionMark(board, 2));
  expect(board.entityStates.map(member => reactionSpent(board, member.instanceId))).toEqual([false, true, true]);
  apply(board, reactionMark(board, 2, false));
  expect(board.entityStates.map(member => reactionSpent(board, member.instanceId))).toEqual([false, true, false]);
  // Member 0 acts now. Advancing to member 1 refreshes only member 1.
  apply(board, { type: 'nextTurn', values: {} });
  expect(actor(board)).toBe(1);
  expect(board.entityStates.map(member => reactionSpent(board, member.instanceId))).toEqual([false, false, false]);
});

test("An event targeting a missing entity throws before changing the encounter.", () => {
  const events: { [K in EntityEvent['type']]: Extract<EntityEvent, { type: K }> } = {
    damage: { type: 'damage', values: { targetId: 99, amount: 1 } },
    heal: { type: 'heal', values: { targetId: 99, amount: 1 } },
    setHp: { type: 'setHp', values: { targetId: 99, hp: 1 } },
    setCurrentHp: { type: 'setCurrentHp', values: { targetId: 99, hp: 1 } },
    setMaxHp: { type: 'setMaxHp', values: { targetId: 99, hp: 1 } },
    setTempHp: { type: 'setTempHp', values: { targetId: 99, tempHp: 1 } },
    setInitiative: { type: 'setInitiative', values: { targetId: 99, initiative: 1 } },
    setConditions: { type: 'setConditions', values: { targetId: 99, conditions: [] } },
    seedPcVitals: { type: 'seedPcVitals', values: { targetId: 99, carryRevision: 0 } },
    setHidden: { type: 'setHidden', values: { targetId: 99, hidden: true } },
    setArmorClass: { type: 'setArmorClass', values: { targetId: 99, ac: 19 } },
    stabilize: { type: 'stabilize', values: { targetId: 99 } },
    setDeathSaves: { type: 'setDeathSaves', values: { targetId: 99, successes: 1, failures: 1 } },
    sheetTrade: { type: 'sheetTrade', values: { targetId: 99 } },
    setSpend: { type: 'setSpend', values: { targetId: 99, kind: 'action', used: true } },
    namedReaction: { type: 'namedReaction', values: { targetId: 99 } },
    moveToGrave: { type: 'moveToGrave', values: { targetId: 99 } },
    restoreFromGrave: { type: 'restoreFromGrave', values: { targetId: 99, hp: 1 } },
  };
  for (const event of Object.values(events)) {
    const s = state(); const before = structuredClone(s);
    expect(() => apply(s, event)).toThrow(); expect(s).toEqual(before);
  }
});

test("Changing encounter settings preserves sibling settings and never buries an entity already at zero HP.", () => {
  const s = state(1); s.entityStates[0].currentHp = 0; s.settings = { ...s.settings, visibility: { monsterHp: 'hidden' } };
  apply(s, { type: 'updateEncounterSettings', values: { patch: { automation: { zeroHpTransfer: 'auto' } } } });
  expect(s.settings).toEqual({ automation: { zeroHpTransfer: 'auto' }, visibility: { monsterHp: 'hidden' } });
  expect(s.entityStates[0].inGrave).toBe(false); expect(s.initiativeOrder).toEqual([0]);
});

test("Valid event sequences preserve HP bounds, initiative membership, unique increasing instance IDs and valid turn bounds after every event (property).", () => {
  const command = fc.record({ kind: fc.constantFrom('add', 'remove', 'bury', 'restore', 'damage', 'heal', 'setHp', 'setCurrentHp', 'setMaxHp', 'temp', 'saves', 'initiative', 'hidden', 'settings', 'phase', 'reset'),
    target: fc.nat(100), amount: fc.integer({ min: 0, max: 50 }), initiative: fc.integer({ min: -20, max: 30 }), flag: fc.boolean() });
  fc.assert(fc.property(fc.array(command, { minLength: 1, maxLength: 40 }), commands => {
    const s = state(2);
    const members = new Map<number, boolean>([[0, false], [1, false]]);
    const history = new Set([0, 1]); let watermark = 2;
    for (const c of commands) {
      const ids = [...members.keys()]; const id = ids[c.target % ids.length];
      let event: DnD5eEncounterEvent;
      if (c.kind === 'add' || (id === undefined && !['settings', 'phase', 'reset'].includes(c.kind))) {
        const newId = s.nextInstanceId; assertFreshId(history, newId);
        history.add(newId); members.set(newId, false);
        event = add({ templateId: c.target % 3, hp: c.amount, currentHp: c.amount / 2, hidden: c.flag });
      } else {
        switch (c.kind) {
          case 'remove': members.delete(id); event = { type: 'removeEntity', values: { instanceId: id } }; break;
          case 'bury': members.set(id, true); event = bury(id); break;
          case 'restore': members.set(id, false); event = { type: 'restoreFromGrave', values: { targetId: id, hp: c.amount } }; break;
          case 'damage': event = damage(id, c.amount); break;
          case 'heal': event = { type: 'heal', values: { targetId: id, amount: c.amount } }; break;
          case 'setHp': case 'setCurrentHp': case 'setMaxHp': event = { type: c.kind, values: { targetId: id, hp: c.amount } }; break;
          case 'temp': event = { type: 'setTempHp', values: { targetId: id, tempHp: c.amount } }; break;
          case 'saves': event = { type: 'setDeathSaves', values: { targetId: id, successes: c.amount % 4, failures: c.target % 4 } }; break;
          case 'initiative': event = { type: 'setInitiative', values: { targetId: id, initiative: c.initiative } }; break;
          case 'hidden': event = { type: 'setHidden', values: { targetId: id, hidden: c.flag } }; break;
          case 'settings': event = { type: 'updateEncounterSettings', values: { patch: { automation: { zeroHpTransfer: c.flag ? 'auto' : 'manual' } } } }; break;
          case 'reset': for (const key of members.keys()) members.set(key, false); event = { type: 'resetEncounter', values: {} }; break;
          default:
            if (s.phase === 'setup' && s.initiativeOrder.length) event = { type: 'startCombat', values: {} };
            else if (s.phase === 'running') event = { type: c.flag ? 'endCombat' : 'nextTurn', values: {} };
            else { for (const key of members.keys()) members.set(key, false); event = { type: 'resetEncounter', values: {} }; }
        }
      }
      const wasBuried = s.entityStates.find(e => e.instanceId === id)?.inGrave;
      const previous = [...s.initiativeOrder];
      apply(s, event);
      expect(new Set(s.entityStates.map(e => e.instanceId))).toEqual(new Set(members.keys()));
      expect(s.entityStates.map(e => e.instanceId).length).toBe(members.size);
      for (const e of s.entityStates) {
        expect(e.inGrave).toBe(members.get(e.instanceId));
        expect(e.currentHp).toBeGreaterThanOrEqual(0); expect(e.currentHp).toBeLessThanOrEqual(e.maxHp);
        expect(e.tempHp).toBeGreaterThanOrEqual(0); expect(s.nextInstanceId).toBeGreaterThan(e.instanceId);
      }
      const active = [...members].filter(([, grave]) => !grave).map(([key]) => key).sort((a, b) => a - b);
      expect([...s.initiativeOrder].sort((a, b) => a - b)).toEqual(active);
      expect(s.nextInstanceId).toBeGreaterThanOrEqual(watermark); watermark = s.nextInstanceId;
      expect(s.currentTurn).toBeGreaterThanOrEqual(0);
      expect(s.currentTurn).toBeLessThanOrEqual(Math.max(0, active.length - 1));
      if (['addEntity', 'setInitiative', 'startCombat', 'resetEncounter'].includes(event.type) || (event.type === 'restoreFromGrave' && wasBuried)) {
        assertSorted(s, event.type === 'resetEncounter' ? [] : previous);
      }
    }
  }), { numRuns: 100 });
});


test('01-F001: Adding an entity during combat inserts it by initiative without changing the current actor', () => {
  for (const turn of [0, 1]) {
    const s = state(2, { currentTurn: turn }); s.entityStates[0].initiative = 10; s.entityStates[1].initiative = -1;
    const acting = actor(s);
    apply(s, add());
    expect(s.initiativeOrder).toEqual([0, 2, 1]);
    expect(actor(s)).toBe(acting); expect(s.currentRound).toBe(1);
  }
  // An order stored unsorted (appended before this rule) is repaired by the next add.
  const s = state(3, { currentTurn: 1 });
  s.entityStates.forEach((e, i) => { e.initiative = [10, -1, 0][i]; });
  apply(s, add());
  expect(s.initiativeOrder).toEqual([0, 2, 3, 1]); expect(actor(s)).toBe(1);
});

const nextTurn = { type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent;

test("Old tied singles take separate turns in saved order through replay and reload", () => {
  const snapshot = state(3, { initiativeOrder: [2, 0, 1], entityStates: [0, 1, 2].map(instanceId =>
    entity({ instanceId, group: 5, initiative: 0 })) });
  for (const board of [structuredClone(snapshot), normalize(snapshot)]) {
    for (const expected of [0, 1, 2]) {
      expect(scheduledSuccessor(rosterState(board))?.memberIds[0]).toBe(expected);
      apply(board, nextTurn);
      expect(actor(board)).toBe(expected);
      expect(normalize(board)).toEqual(board);
    }
    expect(board.currentRound).toBe(2);
  }
});

test("Defeating the leader keeps the shared turn. Removing its survivor gives the queued slot one turn before rollover", () => {
  const saved = normalize(state(4, { currentTurn: 2 }));
  replayRosterChange(saved, { type: "group", memberIds: [2, 3], rollerId: 2, name: "Scouts" });
  replayRosterChange(saved, { type: "park", memberIds: [1] });
  replayRosterChange(saved, { type: "deploy", memberIds: [1], hidden: false, timing: "actNext" });
  for (const board of [structuredClone(saved), normalize(JSON.parse(JSON.stringify(saved)))]) {
    const token = turnToken(board, "run")!;
    apply(board, damage(2));
    apply(board, bury(2));
    expect(currentSlot(board)).toMatchObject({ id: token.slotId, memberIds: [3] });
    expect(advanceTurn(board, "run", token)).toBeNull();
    expect(scheduledSuccessor(rosterState(board))?.memberIds[0]).toBe(1);
    apply(board, { type: "removeEntity", values: { instanceId: 3 } });
    expect([board.currentRound, actor(board)]).toEqual([1, 1]);
    expect(scheduledSuccessor(rosterState(board))?.memberIds[0]).toBe(0);
    apply(board, nextTurn);
    expect([board.currentRound, actor(board)]).toEqual([2, 0]);
  }
});

test("A reserve cannot grant player actions, be targeted or enter initiative on reset and start", () => {
  const board = normalize(state(4));
  replayRosterChange(board, { type: "park", memberIds: [1] });
  replayRosterChange(board, { type: "group", memberIds: [0, 2], rollerId: 0, name: "Pair" });
  apply(board, { type: "resetEncounter", values: {} });
  const reserve = board.entityStates[1];
  const player = { isGm: false, running: true, controls: () => true, hpDisplay: () => "exact" as const };
  expect(isVisibleTo({ userId: 7, isGm: false }, reserve)).toBe(false);
  expect(hasControlledCombatant(player, [reserve])).toBe(false);
  expect(mayAdjustHp(player, board.entityStates, reserve)).toBe(false);
  expect(mayRunEntity(player, reserve)).toBe(false);
  expect(board.roster.groups[0]).toMatchObject({ initiative: 0, initiativeEntered: false });
  apply(board, { type: "setInitiative", values: { targetId: 2, initiative: 0 } });
  expect(board.entityStates.map(member => member.initiativeEntered)).toEqual([true, false, true, false]);
  apply(board, { type: "startCombat", values: {} });
  expect(board.initiativeOrder).toEqual([0, 2, 3]);
  expect(scheduledSuccessor(rosterState(board))?.memberIds[0]).toBe(3);
  apply(board, nextTurn);
  expect(actor(board)).toBe(3);
});

test("A GM legacy edit after reloading an old timed condition keeps its original clock and custom sheet tag", () => {
  const saved = state(1, { currentRound: 5 });
  const fog = { name: "Fog", duration: 4, startedOnRound: 3 };
  const scar = { id: "scar" as PcConditionId, name: "Moon scar" };
  saved.entityStates[0].conditions = [fog, { name: scar.name, duration: null, startedOnRound: null, carry: scar }];
  const board = normalize(saved);
  const previous = structuredClone(board.effects!.legacy);
  apply(board, { type: "setConditions", values: { targetId: 0, conditions: [
    { ...fog, startedOnRound: null }, { name: "Dazed", duration: 1, startedOnRound: null },
  ] } });
  const reloaded = normalize(JSON.parse(JSON.stringify(board)));
  expect(reloaded.effects?.legacy.slice(0, 2)).toEqual(previous);
  expect(reloaded.effects?.legacy[0].clock?.remaining).toBe(2);
  expect(reloaded.entityStates[0].conditions).toMatchObject([fog, { carry: scar }, { name: "Dazed", startedOnRound: 5 }]);
});
