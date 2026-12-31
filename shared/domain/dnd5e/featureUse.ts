import type { PcTiming } from "../../DTO/pcSheets/types.js";
import { at, list, object, oneOf, optional, when, whole, type Check } from "../shapeChecks.js";
import type { WriteValidation } from "../writeValidation.js";
import { rulesFormat, type LastingEffect, type UseRules } from "./useRules.js";

/**
 * One thing a class, species or other feature lets its holder do: `uses` of a catalog option. It says what happens in the
 * format every use has, and beside it what it costs. A feature that lets somebody cast a spell grants that spell instead.
 */
export interface FeatureUse extends UseRules {
  /** Names the use within its option. */
  key: string;
  name: string;
  timing?: Exclude<PcTiming, "other">;
  /** Taken from the feature's own counter of this `resourceKey`. Absent: it costs nothing. */
  cost?: { pool: string; amount: number };
  /** The concentration its user holds ends. */
  endsConcentration?: true;
  effect?: FeatureEffect;
}

export interface FeatureEffect extends LastingEffect {
  /** The number on the feature's card stands beside the effect's name, as it was at the use: "Bardic Inspiration d8". */
  shows?: "printed";
}

export const FEATURE_USE_LIMITS = { uses: 20, key: 64, name: 80, amount: 99 } as const;

const { fields, fit } = rulesFormat({ growing: {}, amount: { printed: optional(oneOf(true)) }, effect: { shows: optional(oneOf("printed")) }, variantRules: {} });

const key: Check = (value, path) => when(typeof value === "string" && value.length <= FEATURE_USE_LIMITS.key && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value), path, "Expected a key of lower-case words joined by hyphens.");
const text = (max: number): Check => (value, path) => when(typeof value === "string" && value !== "" && value.length <= max && value === value.trim(), path, `Expected a trimmed text of 1 to ${max} characters.`);

/** A printed amount is all of it: the card's number has its own addend. */
const printedAlone: Check = (value, path) => (value as unknown as FeatureUse).steps.flatMap(({ results }, step) => results.flatMap((result, place) =>
  "amount" in result && typeof result.amount === "object" && result.amount.printed
    ? when(Object.keys(result.amount).length === 1, at(at(at(at(at(path, "steps"), step), "results"), place), "amount"), "The printed number stands alone.") : []));

const use = object({
  key, name: text(FEATURE_USE_LIMITS.name), timing: optional(oneOf("action", "bonus action", "reaction")),
  cost: optional(object({ pool: text(FEATURE_USE_LIMITS.key), amount: whole(1, FEATURE_USE_LIMITS.amount) })),
  endsConcentration: optional(oneOf(true)), ...fields,
}, (value, path) => [...fit(value, path), ...printedAlone(value, path)]);

const uses: Check = (value, path) => {
  const issues = list(use, 1, FEATURE_USE_LIMITS.uses)(value, path);
  if (issues.length > 0) return issues;
  const keys = (value as FeatureUse[]).map(row => row.key);
  return keys.flatMap((own, index) => when(keys.indexOf(own) === index, at(at(path, index), "key"), "Another use has this key."));
};

/** Refuses any field, kind or combination the format does not name, and reports every problem by input path. */
export function validateFeatureUses(input: unknown, path = ""): WriteValidation<FeatureUse[]> {
  const issues = uses(input, path);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as FeatureUse[] };
}

/** Whether a use rests on a number of its card: one to roll or to show, or the DC or bonus of its tests. */
export function printedNeeds({ steps, effect }: UseRules & { effect?: FeatureEffect }): { dice: boolean; dc: boolean; attack: boolean } {
  const tests = steps.flatMap(step => step.test ?? []);
  return {
    dice: effect?.shows === "printed" || steps.some(({ results }) => results.some(result => "amount" in result && typeof result.amount === "object" && !!result.amount.printed)),
    dc: tests.some(({ kind }) => kind === "save") || [effect, ...effect?.variants?.map(row => row.rules) ?? []].some(rules => rules?.saves?.some(save => save.dc.kind === "sourceDC")),
    attack: tests.some(({ kind }) => kind === "attack"),
  };
}
