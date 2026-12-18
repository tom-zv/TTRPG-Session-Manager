import { expect, test } from "vitest";
import { BUILT_IN_VOCABULARY } from "../../../DTO/dnd5eLibrary/types.js";
import { conditionEndings, STANDARD_CONDITIONS } from "./conditionRules.js";
import { resolveEffectSnapshot, validateEffectPreset } from "./spec.js";

test("the fifteen picker entries resolve in alphabetical order without removing Disease from the library", () => {
  expect(STANDARD_CONDITIONS).toHaveLength(15);
  expect(STANDARD_CONDITIONS).toEqual([...STANDARD_CONDITIONS].sort());
  expect(BUILT_IN_VOCABULARY.condition).toContain("disease");
  for (const name of [...STANDARD_CONDITIONS, "disease"]) {
    expect(validateEffectPreset({ name, conditions: [{ name }] }).ok).toBe(name !== "disease");
  }
});

test("two causes of incapacitation retain separate links after one parent is suppressed", () => {
  const result = resolveEffectSnapshot({
    name: "Trap", conditions: [{ name: "stunned" }, { name: "paralyzed" }],
  }, { overrides: { suppress: ["stunned"] } });
  expect(result).toMatchObject({ ok: true, value: {
    suppress: ["stunned"],
    implications: [
      { parent: "stunned", child: "incapacitated" },
      { parent: "paralyzed", child: "incapacitated" },
    ],
  } });
});

test("overrides cannot create dangling links or cycles, even through an implied condition", () => {
  for (const conditions of [
    [{ name: "prone", dependsOn: "blinded" }],
    [{ name: "prone", dependsOn: "blinded" }, { name: "blinded", dependsOn: "prone" }],
    [{ name: "incapacitated" }, { name: "paralyzed", dependsOn: "incapacitated" }],
  ]) {
    expect(resolveEffectSnapshot({ name: "Trap" }, { overrides: { conditions } }).ok).toBe(false);
  }
});

test("only a lone Grappled condition implies endings", () => {
  const implied = STANDARD_CONDITIONS.filter(name => conditionEndings([{ name }]));
  expect(implied).toEqual(["grappled"]);
  expect(conditionEndings([{ name: "grappled" }])).toEqual(["sourceDead", "sourceIncapacitated"]);
  expect(conditionEndings([{ name: "grappled" }, { name: "poisoned" }])).toBeUndefined();
});
