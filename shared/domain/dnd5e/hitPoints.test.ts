import { describe, expect, test } from "vitest";
import { hitPoints, type HitPointReason } from "./hitPoints.js";
import { spellEffectPreset } from "./spellEffect.js";
import { statChangeTexts, validStatChanges, type GrowingAmount, type HitPointChange } from "./statChange.js";
import { answeredEffect } from "../encounters/dnd5e/useAction/amounts.js";

const more = (amount: HitPointChange["amount"], current?: true): HitPointChange => ({ kind: "add", to: "hpMax", amount, ...(current && { current }) });
const aid = (amount: number): HitPointReason => ({ source: "Aid", id: "aid", rows: [more(amount, true)] });
const bySlot: GrowingAmount = { by: "slot", steps: Array.from({ length: 8 }, (_, i) => [i + 2, 5 * (i + 1)]) };

describe("the Hit Point maximum", () => {
  test("starts from the own one and adds each thing once, the strongest", () => {
    expect(hitPoints(75, [])).toMatchObject({ card: { total: 75, counts: [] }, current: 0 });
    expect(hitPoints(75, [aid(10), aid(5), { source: "Feast", id: "feast", rows: [more(12, true)] }])).toMatchObject({
      card: { total: 97, base: { total: 75 }, counts: [{ source: "Aid", amount: 10 }, { source: "Feast", amount: 12 }], lost: [{ source: "Aid", why: "a stronger one counts" }] },
      current: 22,
    });
  });

  test("tells what raises current Hit Points from what does not", () => {
    expect(hitPoints(40, [aid(5), { source: "Blood", id: "blood", rows: [more(10)] }])).toMatchObject({ card: { total: 55 }, current: 5 });
  });

  test("leaves a number that nobody has typed to the table", () => {
    expect(hitPoints(40, [{ source: "Feast", rows: [more({ ask: "2d10" }, true)] }]).card).toMatchObject({ total: 40, calls: [{ source: "Feast", when: "plus 2d10" }] });
  });
});

test("only whole numbers up to its own limit, and no dice, raise the maximum", () => {
  const valid = (row: object) => validStatChanges([{ kind: "add", to: "hpMax", ...row }]);
  expect([{ amount: 1 }, { amount: 99, current: true }, { amount: { ask: "2d10" } }, { amount: { of: "level" } }, { amount: bySlot }].every(valid)).toBe(true);
  expect([{ amount: 0 }, { amount: -5 }, { amount: 100 }, { amount: 5, current: false }, { amount: 5, when: "raging" }, { amount: { count: 2, sides: 10 } }, { amount: { of: "con" } },
    { amount: { by: "slot", steps: [[2, { count: 1, sides: 6 }]] } }].some(valid)).toBe(false);
  expect(statChangeTexts([more(5, true), more({ of: "level" })])).toEqual(["Hit Point maximum and current Hit Points +5", "Hit Point maximum + character level"]);
});

describe("an effect", () => {
  const spell = (amount: HitPointChange["amount"]) => ({ name: "Aid", level: 2, concentration: false, cast: { steps: [], effect: { duration: { kind: "manual" } as const, changes: [more(amount, true)] } } });
  const at = (castLevel: number) => spellEffectPreset(spell(bySlot), { castLevel })?.changes;

  test("has the number of its slot, up to the highest", () => {
    expect([2, 4, 9].map(at)).toEqual([[more(5, true)], [more(15, true)], [more(40, true)]]);
  });

  test("keeps what was typed, and nothing for a zero or less", () => {
    const { effect } = spell({ ask: "2d10" }).cast;
    const answers: Record<string, number>[] = [{ "2d10": 13 }, {}, { "2d10": 0 }, { "2d10": -3 }];
    expect(answers.map(typed => answeredEffect(effect, typed).changes)).toEqual([[more(13, true)], [more({ ask: "2d10" }, true)], [], []]);
  });
});
