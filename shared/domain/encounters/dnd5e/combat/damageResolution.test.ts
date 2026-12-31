import { expect, test } from "vitest";
import { resolveDamage } from "./damageResolution.js";

const fire = { damageType: "fire", kind: "resistance" } as const;
const shadow = { damageType: "bludgeoning", kind: "resistance", conditionNote: "In dim light" } as const;
const hit = {
  targetId: 1,
  mode: "rolled",
  portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }],
  share: "full",
  defenses: [],
} as const;

function damage(amount: number, targetId = 1) {
  return { targetId, status: "damage", amount };
}

test("Half floors each entered portion before defenses even on an ordinary target", () => {
  const half = { ...hit, share: "half" } as const;
  expect(resolveDamage(hit)).toEqual(damage(14));
  expect(resolveDamage(half)).toEqual(damage(6));
  expect(resolveDamage({ ...half, defenses: [fire, { ...fire, damageType: "Fire" }] })).toEqual(damage(5));
  expect(resolveDamage({ ...half, portions: [{ amount: 14 }] })).toEqual(damage(7));
});

test("rounded-away, skipped and immune hits need neither an HP event nor a ruling", () => {
  const zero = { targetId: 1, status: "zero" };
  const portions = [{ amount: 1 }, { amount: 1, damageType: "bludgeoning" }];
  expect(resolveDamage({ ...hit, share: "half", portions, defenses: [shadow] })).toEqual(zero);
  expect(resolveDamage({ ...hit, share: "zero", portions, defenses: [shadow] })).toEqual(zero);
  const defenses = [{ ...fire, kind: "immunity" }] as const;
  expect(resolveDamage({ ...hit, defenses })).toEqual(damage(9));
  expect(resolveDamage({ ...hit, defenses, portions: [hit.portions[0]] })).toEqual(zero);
});

test("only unknown surviving portions need classification, never confirmed Other", () => {
  const portions = [{ amount: 1 }, { amount: 9 }, { amount: 4, damageType: null }];
  const half = { ...hit, portions, share: "half" } as const;
  expect(resolveDamage(half)).toEqual(damage(6));
  expect(resolveDamage({ ...half, defenses: [fire, fire] })).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "type", portionIndex: 1, damageTypes: ["fire"] }],
  });
});

test("the same conditional text can apply to one recipient and spare another", () => {
  const attack = { ...hit, portions: [{ amount: 11, damageType: "bludgeoning" }] };
  expect(resolveDamage({ ...attack, defenses: [{ damageType: "bludgeoning", kind: "vulnerability" }] }))
    .toEqual(damage(22));
  const mastiff = { ...attack, defenses: [shadow, shadow] };
  expect(resolveDamage(mastiff)).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "ruling", damageType: "bludgeoning", rules: [shadow] }],
  });
  expect(resolveDamage({ ...mastiff, rulings: [{ damageType: "bludgeoning", outcome: "resistance" }] }))
    .toEqual(damage(5));
  expect(resolveDamage({ ...mastiff, targetId: 2, rulings: [{ damageType: "bludgeoning", outcome: "none" }] }))
    .toEqual(damage(11, 2));
});

test("conflicting defenses ask once for the type and use only the adjudicated outcome", () => {
  const defenses = [fire, { ...fire, kind: "vulnerability" }] as const;
  const attack = { ...hit, portions: [hit.portions[0], hit.portions[0]], defenses };
  expect(resolveDamage(attack)).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "ruling", damageType: "fire", rules: defenses }],
  });
  expect(resolveDamage({ ...attack, rulings: [{ damageType: "fire", outcome: "vulnerability" }] }))
    .toEqual(damage(20));
});

test("a recipient override and a settled hit bypass shares, questions and defenses", () => {
  const guard = { ...hit, share: "half", defenses: [fire, shadow], portions: [hit.portions[0], { amount: 9 }] } as const;
  expect(resolveDamage({ ...guard, finalAmount: 8 })).toEqual(damage(8));
  expect(resolveDamage({ ...guard, finalAmount: 0 })).toEqual({ targetId: 1, status: "zero" });
  expect(resolveDamage({ targetId: 2, mode: "resolved", amount: 8 })).toEqual(damage(8, 2));
});

test("an ignored condition leaves no type question for that defense", () => {
  const attack = {
    ...hit, portions: [{ amount: 11 }], defenses: [shadow],
    rulings: [{ damageType: "bludgeoning", outcome: "none" }],
  } as const;
  expect(resolveDamage(attack)).toEqual(damage(11));
  expect(resolveDamage({ ...attack, defenses: [shadow, fire] })).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "type", portionIndex: 0, damageTypes: ["fire"] }],
  });
});

test("a defense without a type never matches Other, and a blank portion type is unknown", () => {
  const blank = [{ damageType: "", kind: "immunity" }, { damageType: " ", kind: "vulnerability", conditionNote: "In dim light" }] as const;
  const attack = { ...hit, portions: [{ amount: 9, damageType: null }, { amount: 4 }, { amount: 2, damageType: " " }] };
  expect(resolveDamage({ ...attack, defenses: blank })).toEqual(damage(15));
  expect(resolveDamage({ ...attack, defenses: [...blank, fire] })).toEqual({
    targetId: 1, status: "pending", questions: [
      { kind: "type", portionIndex: 1, damageTypes: ["fire"] }, { kind: "type", portionIndex: 2, damageTypes: ["fire"] },
    ],
  });
});

test("equivalent qualifiers ask one question in the stored wording, and a blank one asks nothing", () => {
  expect(resolveDamage({ ...hit, defenses: [fire, { ...fire, conditionNote: "" }, { ...fire, conditionNote: " " }] })).toEqual(damage(11));
  const attack = { ...hit, portions: [{ amount: 11, damageType: "Bludgeoning" }] };
  expect(resolveDamage({ ...attack, defenses: [shadow, { ...shadow, conditionNote: "in dim light " }] })).toEqual({
    targetId: 1, status: "pending", questions: [{ kind: "ruling", damageType: "bludgeoning", rules: [shadow] }],
  });
});

test("certain immunity settles a type beside a resistance, and a certain resistance one that depends on something", () => {
  const immune = { ...fire, kind: "immunity" } as const, dim = { ...fire, conditionNote: "in dim light" } as const;
  const attack = { ...hit, portions: [hit.portions[0]] };
  expect(resolveDamage({ ...attack, defenses: [fire, immune] })).toEqual({ targetId: 1, status: "zero" });
  expect(resolveDamage({ ...attack, defenses: [dim, fire] })).toEqual(resolveDamage({ ...attack, defenses: [fire] }));
  expect(resolveDamage({ ...attack, defenses: [fire, { ...immune, conditionNote: "in dim light" }] })).toMatchObject({ status: "pending" });
});
