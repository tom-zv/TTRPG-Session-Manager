import { expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { EffectOverrides } from "shared/DTO/effects/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { DefenseChange, StatChange } from "shared/domain/dnd5e/statChange.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { defensesNow, normalizeDamageDefenses, ownDefenses, resolvedDamageDefenses } from "./damageDefenses.js";
import type { EffectApplication } from "./effectsState.js";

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
  expect(resolvedDamageDefenses(ownDefenses(base, [ring("a", false)]))).toEqual([poison]);
  expect(resolvedDamageDefenses(ownDefenses(base, [ring("a", true), ring("b", true)]))).toEqual([{ ...fire, sources: ["Family ring"] }, poison]);
  expect(resolvedDamageDefenses(ownDefenses({}))).toEqual([]);
});

const gives = (mode: DefenseChange["mode"], value: string): StatChange => ({ kind: "defense", mode, value });
const effect = (id: number, name: string, changes: StatChange[], recipient: { dormant?: true; overrides?: EffectOverrides } = {}): EffectApplication => {
  const result = resolveEffectSnapshot({ name, changes });
  if (!result.ok) throw new Error("Invalid effect");
  return { id, revision: 1, source: "manual", snapshot: result.value, clock: null, recipients: [{ id: id + 10, instanceId: 1, overrides: {}, ...recipient }] };
};

test("an effect defends whoever it is on while it counts there, under its name and beside what they have themselves", () => {
  const own = ownDefenses({ resistances: [{ damageType: "cold" }], conditionImmunities: [{ conditionName: "charmed" }] });
  const applications = [
    effect(1, "Rage", [gives("resist", "slashing")]), effect(2, "Stoneskin", [gives("resist", "slashing"), gives("conditionImmune", "prone")]),
    effect(3, "Waiting", [gives("immune", "fire")], { dormant: true }),
    effect(4, "Switched off here", [gives("immune", "acid")], { overrides: { changes: [] } }),
  ];
  const now = defensesNow(own, { applications }, 1);
  expect(resolvedDamageDefenses(now)).toEqual([
    { damageType: "cold", kind: "resistance" }, { damageType: "slashing", kind: "resistance", sources: ["Rage", "Stoneskin"] }]);
  expect(now.conditionImmune).toEqual([{ value: "charmed" }, { value: "prone", sourceLabel: "Stoneskin" }]);
  expect(defensesNow(own, { applications }, 2)).toEqual(own);
});
