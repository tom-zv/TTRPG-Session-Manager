import { expect, test } from "vitest";
import { applyRosterChange, normalizeRoster } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { entity, state, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { druidFixture, id, run, src, summonerFixture, use } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { enterDruidRound } from "shared/domain/encounters/dnd5e/pcDruid/timing.js";
import { classTurn } from "./classBoard.js";
import { druidBoardEffects } from "./druidBoard.js";

const totem = () => use(druidFixture(12, "shepherd"), { kind: "totem", spirit: "hawk" }).play;

test.each([false, true])("Totem lasts ten regular rounds even when an extra turn opens combat (%s)", extra => {
  const member = entity({ initiative: 12, initiativeEntered: true });
  const initial = normalizeRoster(state(1, { phase: "setup", currentRound: 0, entityStates: [member] }));
  let before = extra ? withExtraTurn(initial, member.instanceId, 18) : initial;
  let play = enterDruidRound(totem(), 1);
  for (let step = 0; step <= (extra ? 21 : 10); step++) {
    const event: DnD5eEncounterEvent = step ? { type: "nextTurn", values: {} } : { type: "startCombat", values: { blanksLast: true } };
    const after = structuredClone(before);
    DnD5eEventProcessor.applyEvent(after, event);
    const boundary = classTurn(before, after, [event]);
    expect(boundary?.memberIds).toEqual([member.instanceId]);
    play = druidBoardEffects(play, member, [event], boundary);
    const elapsed = extra ? Math.max(0, Math.floor((step - 1) / 2)) : step;
    expect(play.druid?.clocks?.[0]?.rounds ?? 0).toBe(10 - elapsed);
    before = after;
  }
  expect(before.currentRound).toBe(11);
  expect(play.druid?.totem).toBeUndefined();
});

test("losing a group member keeps the turn, losing the last one opens it and binding late starts the clock now", () => {
  const before = applyRosterChange(normalizeRoster(state(3, { currentRound: 5 })),
    { type: "group", name: "Band", memberIds: [0, 1], rollerId: 0 })!;
  const first = applyRosterChange(before, { type: "bury", instanceId: 1 })!;
  const bury = (targetId: number) => ({ type: "moveToGrave", values: { targetId } } as const);
  expect(classTurn(before, first, [bury(1)])).toBeUndefined();
  const after = applyRosterChange(first, { type: "bury", instanceId: 0 })!;
  const turn = classTurn(first, after, [bury(0)]);
  expect(turn).toEqual({ memberIds: [2], countRound: true, round: 5 });
  const druid = after.entityStates.find(({ instanceId }) => instanceId === 2)!;
  const play = totem();
  const joined = enterDruidRound(play, 5);
  expect(druidBoardEffects(joined, druid, [], turn)).toBe(joined);
  expect(enterDruidRound(joined)).toEqual(play);
  const ticked = druidBoardEffects(enterDruidRound(play, 4), druid, [], turn);
  expect(ticked.druid?.clocks?.[0]).toEqual({ effect: "totem", rounds: 9, countedRound: 5 });
  expect(druidBoardEffects(ticked, druid, [], turn)).toBe(ticked);
});

test("Lunar Form and step refresh each turn, Primal Strike only on the owner's turn, duration only on a regular turn", () => {
  const member = entity({ instanceId: 5, tempHp: 42 });
  const wolf = use(use(druidFixture(14), { kind: "shape", form: 0 }), { kind: "lunar" });
  const hit = use(use(wolf, { kind: "step" }), { kind: "primalStrike", element: "cold" });
  const turn = { memberIds: [4], countRound: true, round: 2 };
  const others = druidBoardEffects(enterDruidRound(hit.play, 1), member, [], turn);
  expect(others.druid?.lunar).toBeUndefined();
  expect(others.druid?.step).toBeUndefined();
  expect(others.druid?.primalStrike).toBe("cold");
  const extra = druidBoardEffects(others, member, [], { ...turn, memberIds: [5], countRound: false });
  expect(extra.druid?.primalStrike).toBeUndefined();
  expect(extra.druid?.clocks?.[0]?.rounds).toBe(4200);
  const normal = druidBoardEffects(extra, member, [], { ...turn, memberIds: [5] });
  expect(normal.druid?.clocks?.[0]?.rounds).toBe(4199);
});
test("Regrowth heals again on an extra owner turn while the duration still counts by round", () => {
  const ready = summonerFixture(druidFixture(11, "moon", { warcraft: true }));
  const healing = run(ready, { kind: "cast", sourceId: src, spellId: id("regrowth"), druidChoice: 0,
    payment: { kind: "slot", poolId: "slot:3" } });
  const first = use(healing, { kind: "regrowth", healing: 15 });
  const member = entity({ instanceId: 5 });
  const turn = { memberIds: [4], countRound: false, round: 2 };
  const other = druidBoardEffects(first.play, member, [], turn);
  expect(other.druid?.call?.healedThisTurn).toBe(true);
  const own = druidBoardEffects(other, member, [], { ...turn, memberIds: [5] });
  expect(own.druid?.call?.healedThisTurn).toBeUndefined();
  expect(own.druid?.call?.restored).toBe(15);
  expect(own.druid?.clocks?.[0]?.rounds).toBe(10);
  expect(first.play.druid?.call?.healedThisTurn).toBe(true);
});
test("Starfall and Wrath end on opposite sides of the caster's next turn even without a concentration clock", () => {
  const ready = summonerFixture(druidFixture(11, "moon", { warcraft: true }));
  const wrath = run(ready, { kind: "cast", sourceId: src, spellId: id("wrath"), payment: { kind: "atWill" } });
  const both = run({ ...wrath, druidCalls: ready.druidCalls }, { kind: "cast", sourceId: src, spellId: id("starfall"),
    payment: { kind: "slot", poolId: "slot:4" } });
  const member = entity({ instanceId: 5 });
  const turn = { memberIds: [4], countRound: true, round: 2 };
  const other = druidBoardEffects(both.play, member, [], turn);
  expect(other.druid?.strikes?.starfall?.level).toBe(11);
  const own = druidBoardEffects(other, member, [], { ...turn, memberIds: [5], countRound: false });
  expect(own.druid?.strikes?.wrath?.lastTurn).toBe(true);
  expect(own.druid?.strikes?.starfall).toBeUndefined();
  expect(druidBoardEffects(own, member, [], turn).druid?.strikes).toBeUndefined();
  expect(other.druid?.strikes?.wrath?.lastTurn).toBeUndefined();
});

function burial(initial = normalizeRoster(state(2)), play = totem()) {
  let before = initial;
  play = enterDruidRound(play, before.currentRound);
  function apply(event: DnD5eEncounterEvent) {
    const after = structuredClone(before);
    DnD5eEventProcessor.applyEvent(after, event);
    const owner = after.entityStates.find(row => row.instanceId === 1)!;
    play = druidBoardEffects(play, owner, [event], classTurn(before, after, [event]), { before, after });
    before = after;
    return play;
  }
  return {
    bury: () => apply({ type: "moveToGrave", values: { targetId: 1 } }),
    restore: () => apply({ type: "restoreFromGrave", values: { targetId: 1, hp: 30 } }),
    advance: () => apply({ type: "nextTurn", values: {} }),
  };
}

test.each([9, 18])("a Druid in the grave on initiative %i loses minutes, with no fresh turn benefits", initiative => {
  const initial = normalizeRoster(state(2, { entityStates: [entity({ initiative: 18 }),
    entity({ instanceId: 1, initiative, maxHp: 30, currentHp: 30 })] }));
  const play = totem();
  const t = burial(initial, { ...play, druid: { ...play.druid!, resurgenceUsed: true, primalStrike: "cold" } });
  const buried = t.bury();
  expect(enterDruidRound(buried).druid).not.toHaveProperty("buried");
  for (let step = 0; step < 10; step++) {
    expect(t.advance().druid?.clocks).toMatchObject([{ effect: "totem", rounds: 10 - step }]);
  }
  expect(t.advance().druid?.totem).toBeUndefined();
  expect(t.restore().druid).toEqual({ ...play.druid, clocks: undefined, totem: undefined, resurgenceUsed: true, primalStrike: "cold" });
});

test("restoring and burying again keeps a single tick across regular and extra turns", () => {
  const t = burial(withExtraTurn(normalizeRoster(state(2)), 1, 5));
  t.bury();
  t.advance();
  expect(t.advance().druid?.clocks).toMatchObject([{ rounds: 9 }]);
  t.restore();
  t.bury();
  expect(t.advance().druid?.clocks).toMatchObject([{ rounds: 8 }]);
  t.restore();
  expect(t.advance().druid?.clocks).toMatchObject([{ rounds: 7 }]);
  const extra = t.advance();
  expect(extra.druid?.clocks).toMatchObject([{ rounds: 7 }]);
  expect(extra.druid).not.toHaveProperty("buried");
});

test("a buried Druid's Wrath expires at the end of the group's turn, reserve time stays frozen", () => {
  const original = normalizeRoster(state(3));
  const group = applyRosterChange(original, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  const ready = summonerFixture(druidFixture(11, "moon", { warcraft: true }));
  const wrath = run(ready, { kind: "cast", sourceId: src, spellId: id("wrath"), payment: { kind: "atWill" } });
  const t = burial(group, wrath.play);
  t.bury();
  expect(t.advance().druid?.strikes?.wrath?.lastTurn).toBe(true);
  expect(t.advance().druid?.strikes).toBeUndefined();
  const parked = burial(applyRosterChange(original, { type: "park", memberIds: [1] })!);
  for (let i = 0; i < 15; i++) parked.advance();
  expect(parked.advance().druid?.clocks).toMatchObject([{ effect: "totem", rounds: 10 }]);
});
