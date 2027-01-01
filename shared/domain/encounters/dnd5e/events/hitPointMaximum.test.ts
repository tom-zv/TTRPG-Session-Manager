import { expect, test } from "vitest";
import type { HitPointChange } from "shared/domain/dnd5e/statChange.js";
import { changeEffects, type EffectChange } from "../combat/applications.js";
import { fullHpNow } from "../combat/hitPointsNow.js";
import { rosterState } from "../combat/rosterReplay.js";
import { entity, state } from "../testSupport.js";
import { DnD5eEventProcessor } from "./EventProcessor.js";
import type { DnD5eEncounterEvent } from "./types.js";

/** A fight with one wounded creature (0) and two who can give it something. */
function fight(currentHp: number, maxHp = 75, more: Parameters<typeof entity>[0] = {}) {
  const board = rosterState(state(3));
  Object.assign(board.entityStates[0], { currentHp, maxHp, ...more });
  const act = (...events: DnD5eEncounterEvent[]) => { for (const event of events) DnD5eEventProcessor.applyEvent(board, event); };
  const change = (command: EffectChange) => {
    const next = changeEffects(board.effects!, rosterState(board), command)!;
    const { nextId, applications: after, pending, legacy, manualConcentration, fallenProne } = next;
    const applications = [...new Set([...board.effects!.applications, ...after].map(({ id }) => id))];
    act({ type: "effectChange", values: { kind: "manual", affectedIds: [0], references: [], nextId,
      resolved: { applications: after, pending, legacy, manualConcentration, fallenProne },
      keys: { applications, legacy: [], pending: [], manualConcentration: [], fallenProne: [] } } });
  };
  const give = (source: number, name: string, amount: number, row: Partial<HitPointChange> = { current: true }) => {
    change({ type: "apply", source, targets: [{ instanceId: 0 }], preset: { name, changes: [{ kind: "add", to: "hpMax", amount, ...row }] } });
    return board.effects!.applications.at(-1)!.id;
  };
  const end = (applicationId: number) => change({ type: "remove", applicationId, revision: board.effects!.applications.find(({ id }) => id === applicationId)!.revision });
  const edit = (applicationId: number, amount: number) => change({ type: "edit", applicationId, revision: board.effects!.applications.find(({ id }) => id === applicationId)!.revision,
    overrides: { changes: [{ kind: "add", to: "hpMax", amount, current: true }] } });
  const target = () => board.entityStates[0];
  const hp = () => `${target().currentHp}/${fullHpNow(target(), board.effects)}`;
  return { board, act, give, edit, end, target, hp };
}
const hit = (amount: number): DnD5eEncounterEvent => ({ type: "damage", values: { targetId: 0, amount } });
const heal = (amount: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId: 0, amount } });

test("Aid raises both numbers, and its end takes only what is over the maximum", () => {
  const game = fight(12);
  const aid = game.give(1, "Aid", 5);
  expect(game.hp()).toBe("17/80");
  game.act(hit(8));
  expect(game.hp()).toBe("9/80");
  game.end(aid);
  expect(game.hp()).toBe("9/75");
  expect(game.target().maxHp).toBe(75);
});

test("healing fills to the raised maximum, and the end of Aid cuts it", () => {
  const game = fight(12);
  const aid = game.give(1, "Aid", 5);
  game.act(heal(100));
  expect(game.hp()).toBe("80/80");
  game.end(aid);
  expect(game.hp()).toBe("75/75");
});

test("a second Aid counts as the higher of the two and raises current Hit Points only by the difference", () => {
  const game = fight(12);
  const first = game.give(1, "Aid", 5), second = game.give(2, "Aid", 10);
  expect(game.hp()).toBe("22/85");
  game.end(first);
  expect(game.hp()).toBe("22/85");
  game.end(second);
  expect(game.hp()).toBe("22/75");
});

test("an amount corrected on a running effect moves both numbers by the difference, and down only the maximum", () => {
  const game = fight(12);
  const aid = game.give(1, "Aid", 5);
  game.edit(aid, 10);
  expect(game.hp()).toBe("22/85");
  game.edit(aid, 5);
  expect(game.hp()).toBe("22/80");
});

test("someone at 0 Hit Points is up again with what Aid gives, and their death saves are over", () => {
  const game = fight(0, 75, { deathSaveSuccesses: 1, deathSaveFailures: 2 });
  game.give(1, "Aid", 5);
  expect(game.hp()).toBe("5/80");
  expect(game.target()).toMatchObject({ deathSaveSuccesses: 0, deathSaveFailures: 0 });
});

test("the dead get the maximum and no Hit Points", () => {
  const dead = fight(0, 75, { deathSaveFailures: 3 });
  dead.give(1, "Aid", 5);
  expect([dead.hp(), dead.target().deathSaveFailures]).toEqual(["0/80", 3]);
});

test("what raises only the maximum leaves current Hit Points", () => {
  const game = fight(12);
  game.give(1, "Vampiric Blood", 10, {});
  expect(game.hp()).toBe("12/85");
});

test("before the fight current Hit Points are typed, and an effect only cuts them", () => {
  const game = fight(75);
  game.board.phase = "setup";
  const aid = game.give(1, "Aid", 5);
  expect(game.hp()).toBe("75/80");
  game.act({ type: "setCurrentHp", values: { targetId: 0, hp: 80 } });
  game.end(aid);
  expect(game.hp()).toBe("75/75");
});

test("current Hit Points typed above the maximum stop at it, and the own maximum stays", () => {
  const game = fight(12);
  game.give(1, "Aid", 5);
  game.act({ type: "setCurrentHp", values: { targetId: 0, hp: 82 } });
  expect([game.hp(), game.target().maxHp]).toEqual(["80/80", 75]);
});

test("a typed own maximum cuts and never fills, under an effect as without one", () => {
  const game = fight(70);
  game.give(1, "Aid", 5);
  game.act({ type: "setMaxHp", values: { targetId: 0, hp: 68 } });
  expect(game.hp()).toBe("73/73");
  game.act({ type: "setMaxHp", values: { targetId: 0, hp: 75 } });
  expect(game.hp()).toBe("73/80");
});

test("what returns from the grave stops at the maximum in use", () => {
  const game = fight(0);
  game.give(1, "Aid", 5);
  game.act({ type: "moveToGrave", values: { targetId: 0 } });
  game.act({ type: "restoreFromGrave", values: { targetId: 0, hp: 99 } });
  expect(game.hp()).toBe("80/80");
});
