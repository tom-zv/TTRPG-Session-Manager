import { expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { damageDefenses, normalizeDamageDefenses } from "./damageDefenses.js";

const ring = (rowId: string, equipped: boolean, value = "fire"): PcInventoryRow => ({
  rowId, name: "Family ring", quantity: 1, equipped,
  rules: { effects: [
    { kind: "defense", mode: "resist", value }, { kind: "defense", mode: "conditionImmune", value: "charmed" },
  ] satisfies ItemEffect[] },
});
const fire = { damageType: "fire", kind: "resistance" } as const;

test("repeats of a rule count once and keep the qualifier as it was first written", () => {
  const note = "From Nonmagical Attacks, while in dim light";
  expect(normalizeDamageDefenses([
    { damageType: " Slashing", kind: "resistance", conditionNote: note },
    { damageType: "slashing", kind: "resistance", conditionNote: ` ${note.toLowerCase()} ` },
    fire, { ...fire, conditionNote: "" }, { ...fire, conditionNote: "  " },
  ])).toEqual([{ damageType: "slashing", kind: "resistance", conditionNote: note }, fire]);
});

test("conflicting kinds and different qualifiers stay, and a rule without a type is dropped", () => {
  const conflicts = [fire, { ...fire, kind: "vulnerability" }, { ...fire, conditionNote: "while raging" }] as const;
  expect(normalizeDamageDefenses([...conflicts, { ...fire, damageType: "" }, { ...fire, damageType: " " }])).toEqual(conflicts);
});

test("only active gear adds damage rules, two copies add one, and condition immunity adds none", () => {
  const base = { immunities: [{ damageType: "poison" }], conditionImmunities: [{ conditionName: "poisoned" }] };
  const poison = { damageType: "poison", kind: "immunity" };
  expect(damageDefenses(base, [ring("a", false)])).toEqual([poison]);
  expect(damageDefenses(base, [ring("a", true), ring("b", true)])).toEqual([fire, poison]);
  expect(damageDefenses({})).toEqual([]);
});
