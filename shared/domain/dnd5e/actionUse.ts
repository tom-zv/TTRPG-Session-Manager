import { object, oneOf, optional, when, type Check } from "../shapeChecks.js";
import type { WriteValidation } from "../writeValidation.js";
import { rulesFormat, type LastingEffect, type UseRules } from "./useRules.js";

/**
 * What a creature's action or trait leaves: `use_rules` beside its text. The attack, the damage, the saves and their DC are
 * read from that text each time, so a step here only names its test, and what the text already deals is not repeated.
 */
export interface ActionUse extends UseRules {
  /** The creature concentrates on the effect. A part of it that lies on somebody else says that it does not. */
  concentration?: true;
}

const { fields, fit } = rulesFormat({ growing: {}, amount: {}, effect: {}, variantRules: { concentration: optional(oneOf(false)) } });
const held: Check = (value, path) => {
  const { concentration, effect } = value as unknown as ActionUse & { effect?: LastingEffect };
  return when(!concentration || effect !== undefined, path ? `${path}.concentration` : "concentration", "There is no effect to concentrate on.");
};
const action = object({ ...fields, concentration: optional(oneOf(true)) }, (value, path) => [...fit(value, path), ...held(value, path)]);

/** Refuses any field, kind or combination the format does not name, and reports every problem by input path. */
export function validateActionUse(input: unknown, path = ""): WriteValidation<ActionUse> {
  const issues = action(input, path);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as ActionUse };
}
