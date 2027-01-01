import { expect, test } from "vitest";
import { state } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { currentHpAfter, fullHpNow } from "./hitPointsNow.js";
import { normalizeEffects } from "./legacyConditions.js";
import { normalizeRoster } from "./roster.js";

const board = normalizeRoster(state(3));
const none = normalizeEffects(board);
const give = (effects: typeof none, source: number, name: string, amount: number, current = true) => changeEffects(effects, board, {
  type: "apply", source, preset: { name, changes: [{ kind: "add", to: "hpMax", amount, ...(current && { current: true as const }) }] }, targets: [{ instanceId: 1 }],
})!;
const at = (currentHp: number, more: { deathSaveFailures?: number; exhaustion?: number; inGrave?: boolean } = {}) =>
  ({ instanceId: 1, maxHp: 75, currentHp, deathSaveFailures: 0, inGrave: false, ...more });
const aid = give(none, 0, "Aid", 5), stronger = give(aid, 2, "Priest — Aid", 10);

test("the maximum of a creature counts what is on it, and of nobody else", () => {
  expect([aid, stronger].map(effects => fullHpNow(at(12), effects))).toEqual([80, 85]);
  expect(fullHpNow({ instanceId: 2, maxHp: 75 }, aid)).toBe(75);
});

test.each([
  ["Aid begins", at(12), none, aid, 17],
  ["the same Aid again", at(17), aid, give(aid, 2, "Aid", 5), 17],
  ["a stronger one on top gives the difference", at(17), aid, stronger, 22],
  ["the stronger one ends and the first stays", at(85), stronger, aid, 80],
  ["it ends below the maximum", at(9), aid, none, 9],
  ["it ends above the maximum", at(78), aid, none, 75],
  ["at 0 HP", at(0), none, aid, 5],
  ["the dead stay dead", at(0, { deathSaveFailures: 3 }), none, aid, 0],
  ["so do those in the grave", at(0, { inGrave: true }), none, aid, 0],
  ["and those dead of exhaustion", at(0, { exhaustion: 6 }), none, aid, 0],
  ["what raises only the maximum", at(12), none, give(none, 0, "Blood", 10, false), 12],
])("%s", (_, member, before, after, hp) => expect(currentHpAfter(member, before, after, true)).toBe(hp));

test("in setup Hit Points are typed, so only a cut moves them", () => {
  expect([currentHpAfter(at(12), none, aid, false), currentHpAfter(at(80), aid, none, false)]).toEqual([12, 75]);
});
