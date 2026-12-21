import { expect, test } from "vitest";
import type { DamageDefense } from "./damageDefenses.js";
import { retainDamageAnswers, reviewDamage, type DamageHit } from "./damageReview.js";

const shadow = { damageType: "bludgeoning", kind: "resistance", conditionNote: "In dim light" } as const;
const fire = { damageType: "fire", kind: "resistance", conditionNote: "While raging" } as const;
const resist = { damageType: "bludgeoning", outcome: "resistance" } as const;
const ignore = { ...resist, outcome: "none" } as const;
const source = { instanceId: 0, templateId: 12 };

function rolled(defenses: DamageDefense[], targetId = 1) {
  return {
    source, recipient: { instanceId: targetId, templateId: 8 },
    facts: { targetId, status: "known" as const, defenses },
    mode: "rolled", portions: [{ amount: 11, damageType: "bludgeoning" }], share: "full",
  } as const satisfies DamageHit;
}

test("one bludgeoning hit allows separate answers to the same question for two mastiffs", () => {
  const skeleton = rolled([{ damageType: "bludgeoning", kind: "vulnerability" }]);
  const dark = rolled([shadow], 2);
  const light = rolled([shadow], 3);
  expect(reviewDamage({ hit: dark }, dark)).toEqual({
    targetId: 2, status: "pending", questions: [{ kind: "ruling", damageType: "bludgeoning", rules: [shadow] }],
  });
  expect(reviewDamage({ hit: skeleton }, skeleton)).toEqual({ targetId: 1, status: "damage", amount: 22 });
  expect(reviewDamage({ hit: dark, rulings: [resist] }, dark)).toEqual({ targetId: 2, status: "damage", amount: 5 });
  expect(reviewDamage({ hit: light, rulings: [ignore] }, light)).toEqual({ targetId: 3, status: "damage", amount: 11 });
});

test("resistance cannot grant immunity, and each actual question takes at most one answer", () => {
  const hit = rolled([shadow, fire]);
  for (const rulings of [
    [{ ...resist, outcome: "immunity" }], [resist, { ...resist, damageType: " Bludgeoning " }],
    [ignore, resist], [resist, { ...resist, damageType: "fire" }],
  ] as const) {
    expect(reviewDamage({ hit, rulings }, hit).status).toBe("invalid");
  }
  expect(reviewDamage({ hit, rulings: [resist], finalAmount: 7 }, hit).status).toBe("invalid");
  for (const unasked of [
    rolled([{ damageType: "bludgeoning", kind: "resistance" }]),
    { ...hit, share: "zero" }, { ...hit, portions: [{ amount: 11 }] },
    { ...hit, share: "half", portions: [{ amount: 1, damageType: "bludgeoning" }] },
  ] as const) {
    expect(reviewDamage({ hit: unasked, rulings: [ignore] }, unasked).status).toBe("invalid");
  }
});

test("a changed qualifier or new conflict requires fresh consent even when resistance is still possible", () => {
  const hit = rolled([shadow]);
  for (const current of [
    rolled([{ ...shadow, conditionNote: "From nonmagical attacks" }]),
    rolled([shadow, { damageType: "bludgeoning", kind: "vulnerability" }]), rolled([]),
  ]) {
    for (const review of [{ hit }, { hit, rulings: [resist] }, { hit, finalAmount: 8 }]) {
      expect(reviewDamage(review, current)).toEqual({ targetId: 1, status: "stale" });
      expect(retainDamageAnswers(review, current)).toEqual({});
    }
  }
});

test("replacing either combatant or removing credit invalidates both a ruling and a final amount", () => {
  const hit = rolled([shadow]);
  for (const current of [
    { ...hit, source: null }, { ...hit, source: { ...source, instanceId: 2 } },
    { ...hit, source: { ...source, templateId: 13 } }, rolled([shadow], 2),
    { ...hit, recipient: { ...hit.recipient, templateId: 9 } },
    { ...hit, facts: { ...hit.facts, targetId: 2 } },
  ]) {
    for (const review of [{ hit, rulings: [resist] }, { hit, finalAmount: 8 }]) {
      expect(reviewDamage(review, current).status).toBe("stale");
      expect(retainDamageAnswers(review, current)).toEqual({});
    }
  }
  const uncredited = { ...hit, source: null };
  expect(reviewDamage({ hit: uncredited, rulings: [resist] }, uncredited).status).toBe("damage");
  expect(reviewDamage({ hit: uncredited, rulings: [resist] }, hit).status).toBe("stale");
});

test("HP, equivalent facts and ordering do not invalidate answers or replace fresh qualifier text", () => {
  const hit = {
    ...rolled([shadow, fire]),
    portions: [{ amount: 11, damageType: "bludgeoning" }, { amount: 4, damageType: "fire" }],
  };
  const wording = { ...shadow, conditionNote: " in DIM light " };
  const current = {
    ...rolled([fire, wording, shadow, { ...fire, damageType: "cold" }]),
    recipient: { ...hit.recipient, currentHp: 5 },
    portions: [hit.portions[1], { amount: 11, damageType: " Bludgeoning " }],
  };
  const review = { hit, rulings: [{ ...resist, damageType: "fire" }] };
  expect(reviewDamage(review, current)).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "ruling", damageType: "bludgeoning", rules: [wording] }],
  });
  expect(retainDamageAnswers(review, current)).toEqual({ rulings: review.rulings });
  expect(reviewDamage({ hit, finalAmount: 8 }, current)).toEqual({ targetId: 1, status: "damage", amount: 8 });
});

test("editing one type preserves another ruling but requires reviewing the recipient total", () => {
  const hit = {
    ...rolled([shadow, fire]),
    portions: [{ amount: 11, damageType: "bludgeoning" }, { amount: 4, damageType: "fire" }],
  };
  const review = { hit, rulings: [resist, { ...resist, damageType: "fire" }] };
  const final = { hit, finalAmount: 8 };
  for (const current of [
    { ...hit, portions: [hit.portions[0], { amount: 5, damageType: "fire" }] },
    { ...hit, portions: [hit.portions[0], { amount: 4, damageType: null }] },
    { ...hit, portions: [hit.portions[0], hit.portions[1], hit.portions[1]] },
    { ...hit, facts: rolled([shadow, { ...fire, conditionNote: "Underwater" }]).facts },
  ]) {
    expect(reviewDamage(review, current).status).toBe("stale");
    expect(retainDamageAnswers(review, current)).toEqual({ rulings: [resist] });
    expect(reviewDamage(final, current).status).toBe("stale");
    expect(retainDamageAnswers(final, current)).toEqual({});
  }
  const half = { ...hit, share: "half" } as const;
  expect(reviewDamage(review, half).status).toBe("stale");
  expect(retainDamageAnswers(review, half)).toEqual({});
  expect(retainDamageAnswers(final, half)).toEqual({});
});

test("blank and missing types still need classification, while confirmed Other remains unaffected", () => {
  const hit = {
    ...rolled([shadow, { damageType: " ", kind: "immunity" }]),
    portions: [{ amount: 9 }],
  };
  const blank = { ...hit, portions: [{ amount: 9, damageType: " " }] };
  const other = { ...hit, portions: [{ amount: 9, damageType: null }] };
  expect(reviewDamage({ hit }, blank)).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "type", portionIndex: 0, damageTypes: ["bludgeoning"] }],
  });
  expect(reviewDamage({ hit: other }, blank).status).toBe("stale");
  expect(reviewDamage({ hit: other }, other)).toEqual({ targetId: 1, status: "damage", amount: 9 });
});

test("Half uses each portion before defenses and neither final nor already-resolved amounts are adjusted again", () => {
  const hit = {
    ...rolled([shadow]), share: "half",
    portions: [{ amount: 5, damageType: "bludgeoning" }, { amount: 9, damageType: null }],
  } as const;
  expect(reviewDamage({ hit, rulings: [resist] }, hit)).toEqual({ targetId: 1, status: "damage", amount: 5 });
  expect(reviewDamage({ hit, finalAmount: 8 }, hit)).toEqual({ targetId: 1, status: "damage", amount: 8 });
  expect(reviewDamage({ hit, finalAmount: 0 }, hit)).toEqual({ targetId: 1, status: "zero" });
  const skipped = { ...hit, share: "zero" } as const;
  expect(reviewDamage({ hit: skipped }, skipped)).toEqual({ targetId: 1, status: "zero" });
  const resolved = { source, recipient: hit.recipient, facts: hit.facts, mode: "resolved", amount: 8 } as const;
  expect(reviewDamage({ hit: resolved }, resolved)).toEqual({ targetId: 1, status: "damage", amount: 8 });
  expect(reviewDamage({ hit: resolved, rulings: [ignore] }, resolved).status).toBe("invalid");
});

test("unavailable facts require a table amount while a known empty list takes the roll", () => {
  const hit = rolled([]);
  const unknown = { ...hit, facts: { targetId: 1, status: "unknown" } } as const;
  expect(reviewDamage({ hit }, hit)).toEqual({ targetId: 1, status: "damage", amount: 11 });
  expect(reviewDamage({ hit }, unknown).status).toBe("stale");
  expect(reviewDamage({ hit: unknown }, unknown)).toEqual({ targetId: 1, status: "unknown" });
  const manual = { ...unknown, mode: "settled" } as const;
  expect(reviewDamage({ hit: manual, settledAmount: 6 }, manual)).toEqual({ targetId: 1, status: "damage", amount: 6 });
});

test("a concealed recipient only prompts for or confirms the table amount, even if extra rules are present", () => {
  const hit = {
    source, recipient: { instanceId: 1, templateId: 8 }, mode: "settled", facts: { targetId: 1, status: "settled" },
  } as const;
  for (const defenses of [[], [shadow]]) {
    const current = { ...hit, facts: { ...hit.facts, defenses } };
    expect(reviewDamage({ hit }, current)).toEqual({ targetId: 1, status: "settled" });
    expect(reviewDamage({ hit, settledAmount: 6 }, current)).toEqual({ targetId: 1, status: "damage", amount: 6 });
    expect(reviewDamage({ hit, finalAmount: 6 }, current).status).toBe("invalid");
    expect(reviewDamage({ hit, rulings: [resist] }, current)).toEqual({ targetId: 1, status: "invalid" });
    expect(reviewDamage({ hit: rolled(defenses), rulings: [resist] }, current)).toEqual({ targetId: 1, status: "stale" });
  }
});
