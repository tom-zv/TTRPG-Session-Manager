import { expect, test } from "vitest";
import { applyRosterChange, normalizeRoster } from "shared/domain/encounters/dnd5e/combat/roster.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { entity, state, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { held, sheetOf, use } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { monkReactions } from "shared/domain/encounters/dnd5e/pcMonk/reactions.js";
import { enterMonkRound } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import { encounterEntity } from "../../../../tests/fixtures/encounters.js";
import { classTurn } from "./classBoard.js";
import { monkBoardEffects } from "./monkBoard.js";

const lin = encounterEntity(1);
const first = { memberIds: [1, 2], countRound: false, round: 1 };
const next = { memberIds: [1], countRound: true, round: 2 };

function burial(initial: RosterState, play = use(use(sheetOf(held(18, undefined, ["superior", "patient"])),
  "superior", "resist"), "patient", "dodge").play) {
  let before = initial;
  play = enterMonkRound(play, before.currentRound);
  function apply(event: DnD5eEncounterEvent) {
    const after = structuredClone(before);
    DnD5eEventProcessor.applyEvent(after, event);
    const member = after.entityStates.find(row => row.instanceId === 1)!;
    const turn = classTurn(before, after, [event]);
    play = monkBoardEffects(play, member, turn, { before, after });
    before = after;
    return play;
  }
  return {
    bury: () => apply({ type: "moveToGrave", values: { targetId: 1 } }),
    restore: () => apply({ type: "restoreFromGrave", values: { targetId: 1, hp: 30 } }),
    advance: () => apply({ type: "nextTurn", values: {} }),
    round: () => before.currentRound,
  };
}

test.each([9, 18])("a buried Monk on initiative %i loses Dodge and counts every former turn at 30 HP", initiative => {
  const board = normalizeRoster(state(2, { entityStates: [entity({ initiative: 18 }),
    entity({ instanceId: 1, initiative, maxHp: 30, currentHp: 30 })] }));
  const t = burial(board);
  const buried = t.bury();
  expect(buried.monk?.effects.find(row => row.key === "dodge")?.buried).toMatchObject([{ instanceId: 1, initiative }]);
  const away = enterMonkRound(buried);
  expect(away.monk?.effects.every(row => !row.buried && row.countedRound === undefined)).toBe(true);
  for (let step = 0; step < 10; step++) {
    expect(t.advance().monk!.effects).toMatchObject([{ key: "superior", rounds: 10 - step }]);
  }
  expect(t.advance().monk?.effects).toEqual([]);
  expect(t.round()).toBe(12);
  expect(t.restore().monk?.effects).toEqual([]);
});

test("a brief return, a second burial and an extra turn never count the same minute twice", () => {
  const t = burial(withExtraTurn(normalizeRoster(state(2)), 1, 5));
  t.bury();
  t.advance();
  expect(t.advance().monk?.effects).toMatchObject([{ key: "superior", rounds: 9 }]);
  t.restore();
  t.bury();
  expect(t.advance().monk?.effects).toMatchObject([{ key: "superior", rounds: 8 }]);
  t.restore();
  const ordinary = t.advance();
  expect(ordinary.monk?.effects).toMatchObject([{ key: "superior", rounds: 7 }]);
  const extra = t.advance();
  expect(extra.monk?.effects).toMatchObject([{ key: "superior", rounds: 7 }]);
  expect(extra.monk?.effects[0].buried).toBeUndefined();
});

test("a buried group member counts alongside surviving allies, a reserve keeps its own clock", () => {
  const original = normalizeRoster(state(3));
  const group = applyRosterChange(original, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  const t = burial(group);
  t.bury();
  expect(t.advance().monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }]);
  t.advance();
  expect(t.advance().monk?.effects).toMatchObject([{ key: "superior", rounds: 9 }]);
  const parked = burial(applyRosterChange(original, { type: "park", memberIds: [1] })!);
  for (let i = 0; i < 12; i++) parked.advance();
  expect(parked.advance().monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }, { key: "dodge" }]);
});

test("Hour of Reaping ends after a surviving group finishes, or immediately after a wholly missed turn", () => {
  const fear = use(sheetOf(held(6, "death", ["reaping"])), "reaping", "frighten").play;
  const initial = normalizeRoster(state(3));
  const group = applyRosterChange(initial, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  const t = burial(group, fear);
  t.bury();
  expect(t.advance().monk?.effects).toMatchObject([{ key: "reaping", duration: "turn" }]);
  expect(t.advance().monk?.effects).toEqual([]);
  const alone = burial(initial, fear);
  alone.bury();
  expect(alone.advance().monk?.effects).toEqual([]);
});

test("passing a buried Monk's turn never offers them a new Life Cocoon recovery", () => {
  const wrapped = use(sheetOf(held(6, "mercy", ["mist"])), "wrap", "d8", { rolls: [3] });
  const t = burial(normalizeRoster(state(2)), wrapped.play);
  t.bury();
  expect(t.advance().monk?.effects).toEqual([]);
  expect(t.restore().tempHp).toBe(wrapped.play.tempHp);
});

test("a manual flag stands for the current Monk casting only until release", () => {
  const dark = use(sheetOf(held(14, "shadow", ["darkness"])), "darkness", "cast").play;
  const before = normalizeDnD5eEncounterState(state(2));
  const after = { ...before, effects: { ...before.effects!, manualConcentration: [lin.instanceId] } };
  const member = { ...lin, isConcentrating: true };
  const linked = monkBoardEffects(dark, member, undefined, { before, after });
  expect(linked.monk?.effects[0]).toMatchObject({ key: "darkness", boardLink: 0 });
  const applied: DnD5eEncounterEvent[] = [{ type: "damage", values: { targetId: lin.instanceId, amount: 2 } }];
  expect(monkBoardEffects(linked, member, undefined, { before: after, after, applied })).toBe(linked);
  const end = { before: after, after: before };
  expect(monkBoardEffects(linked, lin, undefined, end).monk?.effects).toEqual([]);
  const released = enterMonkRound(linked);
  expect(released.monk?.effects[0].boardLink).toBeUndefined();
  expect(monkBoardEffects(released, lin, undefined, end)).toBe(released);
});

test("a pre-existing manual flag covers legacy saves but cannot suppress a fresh casting's check", () => {
  const dark = use(sheetOf(held(14, "shadow", ["darkness"])), "darkness", "cast").play;
  const board = normalizeDnD5eEncounterState(state(2));
  board.effects!.manualConcentration = [lin.instanceId];
  const member = { ...lin, isConcentrating: true };
  const applied: DnD5eEncounterEvent[] = [{ type: "damage", values: { targetId: lin.instanceId, amount: 4 } }];
  const hit = (concentrationChecks = true) => {
    const settings = { ...board.settings, automation: { ...board.settings.automation, concentrationChecks } };
    return monkBoardEffects(dark, member, undefined, { before: board, after: { ...board, settings }, applied });
  };
  expect(hit().monk?.effects).toEqual([{ ...dark.monk!.effects[0], concentrationSaves: [10] }]);
  expect(hit(false)).toBe(dark);
  // Before casting identities were recorded, a flag already on the board was the link.
  delete dark.monk!.effects[0].castAt;
  expect(hit()).toBe(dark);
});

test("a campaign with concentration checks off does not prompt, and zero HP still ends the effect", () => {
  const dark = use(sheetOf(held(3, "shadow", ["darkness"])), "darkness", "cast").play;
  const before = normalizeRoster(state(2));
  const after = { ...before, settings: { ...before.settings, automation: { ...before.settings.automation, concentrationChecks: false } } };
  const applied: DnD5eEncounterEvent[] = [{ type: "damage", values: { targetId: 1, amount: 2 } }];
  expect(monkBoardEffects(dark, lin, undefined, { before, after, applied })).toBe(dark);
  expect(monkBoardEffects(dark, { ...lin, currentHp: 0 }, undefined, { before, after, applied }).monk?.effects).toEqual([]);
});

test.each([false, true])("a precombat effect counts ten rounds whether or not an extra slot opens combat (%s)", extra => {
  const member = entity({ initiative: 12, initiativeEntered: true });
  const initial = normalizeRoster(state(1, { phase: "setup", currentRound: 0, entityStates: [member] }));
  let before = extra ? withExtraTurn(initial, member.instanceId, 18) : initial;
  const saved = use(use(sheetOf(held(18, undefined, ["superior", "patient"])), "superior", "resist"), "patient", "dodge");
  let play = enterMonkRound(saved.play, 1);
  const apply = (event: { type: "startCombat"; values: { blanksLast: true } } | { type: "nextTurn"; values: Record<string, never> }) => {
    const after = structuredClone(before);
    DnD5eEventProcessor.applyEvent(after, event);
    const boundary = classTurn(before, after, [event]);
    expect(boundary?.memberIds).toEqual([member.instanceId]);
    play = monkBoardEffects(play, member, boundary);
    before = after;
  };
  apply({ type: "startCombat", values: { blanksLast: true } });
  expect(play.monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }]);
  for (let i = 1; i <= (extra ? 21 : 10); i++) {
    apply({ type: "nextTurn", values: {} });
    const elapsed = extra ? Math.floor((i - 1) / 2) : i;
    expect(play.monk?.effects[0]?.rounds ?? 0).toBe(10 - elapsed);
  }
  expect(before.currentRound).toBe(11);
  expect(play.monk?.effects).toEqual([]);
});

test("only losing the last acting group member hands over to the Monk", () => {
  const before = applyRosterChange(normalizeRoster(state(3, { currentRound: 5 })),
    { type: "group", name: "Band", memberIds: [0, 1], rollerId: 0 })!;
  const first = applyRosterChange(before, { type: "bury", instanceId: 1 })!;
  const bury = (targetId: number) => ({ type: "moveToGrave", values: { targetId } } as const);
  expect(classTurn(before, first, [bury(1)])).toBeUndefined();
  const after = applyRosterChange(first, { type: "bury", instanceId: 0 })!;
  const turn = classTurn(first, after, [bury(0)]);
  expect(turn).toEqual({ memberIds: [2], countRound: true, round: 5 });
  const monk = encounterEntity(2);
  const play = use(sheetOf(held(18, undefined, ["superior"])), "superior", "resist").play;
  const newGrant = enterMonkRound(play, 5);
  expect(monkBoardEffects(newGrant, monk, turn)).toBe(newGrant);
  expect(enterMonkRound(newGrant)).toEqual(play);
  expect(monkBoardEffects(enterMonkRound(play, 4), monk, turn).monk?.effects[0].rounds).toBe(9);
});

test("a grouped or extra turn clears turn limits and Dodge without taking a second tick off Superior Defense", () => {
  const build = held(18, undefined, ["patient", "superior"]);
  const saved = use(use(sheetOf(build), "superior", "resist"), "patient", "dodge").play;
  expect(monkBoardEffects(saved, lin)).toBe(saved);
  const other = monkBoardEffects(saved, lin, { ...next, memberIds: [2] });
  expect(other.monk?.effects.map(row => row.key)).toEqual(["superior", "dodge"]);
  const own = monkBoardEffects(saved, lin, first);
  expect(own.monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }]);
  const following = monkBoardEffects(own, lin, next);
  expect(following.monk?.effects).toMatchObject([{ key: "superior", rounds: 9 }]);
  expect(monkBoardEffects(following, lin, next)).toBe(following);
  let ended = following;
  for (let i = 0; i < 9; i++) ended = monkBoardEffects(ended, lin, { ...next, round: 3 + i });
  expect(ended.monk?.effects).toEqual([]);
  expect(saved.monk?.effects.map(row => row.key)).toEqual(["superior", "disengage", "dodge"]);
});

test("the beneficiary's turn removes the self reaction, preserves others, and leaves one replaceable board reminder", () => {
  const build = held(6, "mercy", ["mist"]);
  const own = use(sheetOf(build), "wrap", "d8", { rolls: [3] });
  const both = use(own, "wrap", "d8", { target: "Sam", rolls: [4] });
  const due = monkBoardEffects(both.play, lin, next);
  expect(due.monk?.effects).toMatchObject([{ key: "cocoonDue", amount: 3 }, { key: "mist-other-sam", amount: 4 }]);
  const expired = monkBoardEffects(own.play, lin, next);
  const after = sheetOf(build, { play: expired });
  expect(monkReactions(after).size).toBe(0);
  const again = use(after, "wrap", "d8", { rolls: [7] });
  expect(monkBoardEffects(again.play, lin, next).monk?.effects).toMatchObject([{ key: "cocoonDue", amount: 7 }]);
});
