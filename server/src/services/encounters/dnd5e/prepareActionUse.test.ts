import { expect, test } from "vitest";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { amountsChanged } from "./prepareActionUse.js";

const target = { instanceId: 4, templateId: 9 };
const sent = { totals: [{ step: 0, result: 0, amount: 14 }], rows: [{ step: 0, target, results: [{ result: 0, amount: 6 }], extra: [{ damageType: "fire", amount: 3 }] }],
  added: [{ kind: "damage", target, damageType: "cold", amount: 5 }] } as unknown as UseIntent;
const applied = (patch: object) => ({ ...structuredClone(sent), ...patch }) as UseIntent;

test("the player hears of another number, and not of one that a save, a miss or a target left out made needless", () => {
  expect(amountsChanged(sent, applied({}))).toBe(false);
  expect(amountsChanged(sent, applied({ totals: [], rows: [], added: [] }))).toBe(false);
  expect(amountsChanged(sent, applied({ rows: [{ step: 0, target, outcome: "resisted" }] }))).toBe(false);
  expect(amountsChanged(sent, applied({ totals: [{ step: 0, result: 0, amount: 7 }] }))).toBe(true);
  expect(amountsChanged(sent, applied({ rows: [{ ...sent.rows[0], extra: [{ damageType: "fire", amount: 1 }] }] }))).toBe(true);
  expect(amountsChanged(sent, applied({ added: [{ ...sent.added[0], amount: 0 }] }))).toBe(true);
});

test("leaving out one of several added amounts is not a change to the others, and a number typed for an effect counts like any other", () => {
  const two = applied({ typed: { "Bonus to AC": 3 }, added: [{ ...sent.added[0], damageType: "fire", amount: 3 }, { ...sent.added[0], amount: 7 }] });
  expect(amountsChanged(two, { ...two, added: [two.added[1]] })).toBe(false);
  expect(amountsChanged(two, applied({ added: [{ ...sent.added[0], damageType: "force", amount: 7 }] as UseIntent["added"] }))).toBe(false);
  expect(amountsChanged(two, applied({ added: [{ ...sent.added[0], amount: 6 }] }))).toBe(true);
  expect(amountsChanged(two, { ...two, typed: { "Bonus to AC": 5 } })).toBe(true);
  expect(amountsChanged(two, { ...two, typed: {} })).toBe(false);
});
