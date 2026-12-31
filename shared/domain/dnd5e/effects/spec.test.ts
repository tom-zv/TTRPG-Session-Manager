import { expect, test } from "vitest";
import type { EffectPreset, EffectSave } from "../../../DTO/effects/types.js";
import { resolveEffectSnapshot, validateEffectPreset } from "./spec.js";

const repeat: EffectSave = {
  anchor: "target", boundary: "end", ability: "wis", dc: { kind: "sourceDC" },
  onSuccess: "endRecipient", onFailure: "continue",
};
const candidateId = "2024|xphb|spell|hold%20person";
function holdPerson(): EffectPreset {
  return {
    name: "Hold Person", sources: [{ candidateId }], concentration: true,
    duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" },
    conditions: [{ name: "paralyzed" }], saves: [repeat],
  };
}

test("Hold Person freezes source identity, repeat save and timing independently for each recipient", () => {
  const preset = holdPerson();
  const context = { sourceDC: 16 };
  const first = resolveEffectSnapshot(preset, { context, overrides: { suppress: ["paralyzed"] } });
  preset.name = "Renamed";
  const second = resolveEffectSnapshot(preset, { context });
  preset.sources?.splice(0);
  preset.conditions?.splice(0);
  expect(first).toMatchObject({ ok: true, value: {
    name: "Hold Person", concentration: true, suppress: ["paralyzed"], sources: [{ candidateId }],
    duration: { kind: "rounds", count: 10, anchor: "source", boundary: "start" },
    saves: [{ ...repeat, dc: 16 }], conditions: [{ name: "paralyzed" }],
  } });
  expect(second).toMatchObject({ ok: true, value: {
    name: "Renamed", sources: [{ candidateId }], suppress: [], conditions: [{ name: "paralyzed" }],
  } });
});

test("a name alone is manual and explicit clears win over selected variant rules", () => {
  const preset = { name: "Ward" };
  expect(resolveEffectSnapshot(preset)).toMatchObject({ ok: true, value: { duration: { kind: "manual" }, saves: [] } });
  const variant = { key: "brief", name: "Brief", rules: {
    concentration: true, reference: "Ward", duration: { kind: "nextTurn", anchor: { instanceId: 0 }, boundary: "end" },
  } };
  const ward = { ...preset, variants: [variant] };
  const result = resolveEffectSnapshot(ward, { variantKey: "brief", overrides: { concentration: false, reference: null } });
  expect(result).toMatchObject({ ok: true, value: { concentration: false, duration: variant.rules.duration } });
  expect(result).not.toHaveProperty("value.reference");
  expect(resolveEffectSnapshot(ward, { variantKey: "missing" }).ok).toBe(false);
  expect(validateEffectPreset({ ...ward, variants: [variant, variant] }).ok).toBe(false);
});

test("only supplied feature values resolve and missing values use fallback or manual entry", () => {
  const saves = [
    { kind: "feature", key: "a" }, { kind: "feature", key: "b", fallback: 12 },
    { kind: "sourceDC" }, { kind: "manual" }, { kind: "proficiency" }, { kind: "fixed", value: 11 },
  ].map(dc => ({ ...repeat, dc }));
  const result = resolveEffectSnapshot({ name: "Trap", saves }, {
    context: { features: new Map([["a", 15]]), proficiency: 4 },
  });
  expect(result.ok && result.value.saves.map(save => save.dc)).toEqual([15, 12, null, null, 4, 11]);
});

test("invalid DCs and expressions cannot enter through presets, overrides or resolved values", () => {
  for (const dc of [
    { kind: "fixed", value: 0 }, { kind: "fixed", value: 12.5 }, { kind: "sourceDC", fallback: -1 },
    { kind: "expression", value: "8 + proficiency" }, { kind: "sourceDC", expression: "roll()" },
  ]) {
    const saves = [{ ...repeat, dc }];
    expect(validateEffectPreset({ name: "Trap", saves }).ok).toBe(false);
    expect(resolveEffectSnapshot(holdPerson(), { overrides: { saves } }).ok).toBe(false);
  }
  expect(resolveEffectSnapshot(holdPerson(), { context: { sourceDC: NaN } }).ok).toBe(false);
});

test("a recipient override cannot change provenance, suppress absent conditions or invent timing", () => {
  for (const overrides of [
    { sources: [] }, { suppress: ["blinded"] }, { conditions: [{ name: "paralyzed", carry: true }] },
    { duration: { kind: "rounds", count: 0, boundary: "start", anchor: "target" } },
    { duration: { kind: "nextTurn", anchor: "other", boundary: "end" } },
  ]) expect(resolveEffectSnapshot(holdPerson(), { overrides }).ok).toBe(false);
});

test("undefined optional preset fields validate as absent", () => {
  expect(validateEffectPreset({
    name: "Ward", category: undefined, sources: undefined, variants: undefined, conditions: undefined,
  }).ok).toBe(true);
});

test("undefined variant and override rules inherit while false and empty lists replace", () => {
  const preset = {
    ...holdPerson(), reference: "Base",
    variants: [{ key: "brief", name: "Brief", rules: { duration: undefined, reference: "Brief" } }],
  };
  expect(resolveEffectSnapshot(preset, {
    variantKey: "brief", overrides: { duration: undefined, reference: undefined, concentration: false, saves: [] },
  })).toMatchObject({ ok: true, value: {
    duration: { kind: "rounds", count: 10 }, reference: "Brief", concentration: false, saves: [],
  } });
});

test("endings survive validation and variants, while unknown or repeated values are refused", () => {
  const preset: EffectPreset = { ...holdPerson(), endsWhen: ["sourceDead", "sourceConcentrationEnds"],
    variants: [{ key: "held", name: "Held", rules: { endsWhen: ["sourceIncapacitated"] } }] };
  expect(validateEffectPreset(JSON.parse(JSON.stringify(preset)))).toEqual({ ok: true, value: preset });
  expect(resolveEffectSnapshot(preset)).toMatchObject({ ok: true, value: { endsWhen: preset.endsWhen } });
  expect(resolveEffectSnapshot(preset, { variantKey: "held" })).toMatchObject({ ok: true, value: { endsWhen: ["sourceIncapacitated"] } });
  expect(resolveEffectSnapshot(preset, { overrides: { endsWhen: [] } })).toMatchObject({ ok: true, value: { endsWhen: [] } });
  expect(resolveEffectSnapshot(holdPerson())).not.toHaveProperty("value.endsWhen");
  for (const endsWhen of [["sourceParked"], ["sourceDead", "sourceDead"], "sourceDead", null]) {
    expect(validateEffectPreset({ ...holdPerson(), endsWhen }).ok).toBe(false);
  }
});

test("a defense names a known damage type or condition once, and a variant can drop those of its effect", () => {
  const changes = [{ kind: "defense", mode: "resist", value: "fire" }, { kind: "defense", mode: "conditionImmune", value: "prone" }];
  const preset = { name: "Ward", changes, variants: [{ key: "burned", name: "Burned", rules: { changes: [] } }] };
  expect(resolveEffectSnapshot(preset)).toMatchObject({ ok: true, value: { changes } });
  expect(resolveEffectSnapshot(preset, { variantKey: "burned" })).toMatchObject({ ok: true, value: { changes: [] } });
  for (const wrong of [[changes[0], changes[0]], [{ ...changes[0], value: "prone" }], [{ ...changes[1], value: "fire" }], [{ ...changes[0], mode: "halve" }], [{ ...changes[0], when: "raging" }]]) {
    expect(validateEffectPreset({ name: "Ward", changes: wrong }).ok).toBe(false);
  }
});
