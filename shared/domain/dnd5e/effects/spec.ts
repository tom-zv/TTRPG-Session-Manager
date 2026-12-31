import type {
  EffectContext, EffectOverrides, EffectPreset, EffectRules, EffectSnapshot, EffectValue,
} from "../../../DTO/effects/types.js";
import type { WriteValidation } from "../../writeValidation.js";
import { statChangeTexts, validStatChanges } from "../statChange.js";
import { conditionImplications, isStandardCondition } from "./conditionRules.js";

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const only = (input: Fields, keys: string[]) => Object.keys(input).every(key => keys.includes(key));
const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const list = (value: unknown, valid: (item: unknown) => boolean) =>
  Array.isArray(value) && Array.from(value).every(valid);
const invalid = (path: string, message: string) => ({ ok: false as const, issues: [{ path, message }] });

function validDC(value: unknown) {
  if (!record(value)) return false;
  switch (value.kind) {
    case "manual": return only(value, ["kind"]);
    case "fixed": return only(value, ["kind", "value"]) && positive(value.value);
    case "feature": return only(value, ["kind", "key", "fallback"]) && text(value.key)
      && (value.fallback === undefined || positive(value.fallback));
    case "sourceDC":
    case "proficiency": return only(value, ["kind", "fallback"])
      && (value.fallback === undefined || positive(value.fallback));
    default: return false;
  }
}

function resolveDC(dc: EffectValue, context: EffectContext) {
  switch (dc.kind) {
    case "manual": return null;
    case "fixed": return dc.value;
    case "feature": return context.features?.get(dc.key) ?? dc.fallback ?? null;
    default: return context[dc.kind] ?? dc.fallback ?? null;
  }
}

function timing({ anchor, boundary }: Fields) {
  return (boundary === "start" || boundary === "end") && (anchor === "source" || anchor === "target"
    || (record(anchor) && only(anchor, ["instanceId"])
      && (anchor.instanceId === 0 || positive(anchor.instanceId))));
}

function duration(value: unknown) {
  if (!record(value)) return false;
  if (value.kind === "manual") return only(value, ["kind"]);
  if (!timing(value)) return false;
  if (value.kind === "nextTurn") return only(value, ["kind", "anchor", "boundary"]);
  return only(value, ["kind", "anchor", "boundary", "count"]) && positive(value.count)
    && (value.kind === "rounds" || (value.kind === "minutes" && positive(value.count * 10)));
}

/** Every rule of an effect. The compiler asks for a new one here, and whatever copies, shows or keeps rules reads this list.
 * A `grant` gives its bearer something by itself, with no condition behind it. */
const RULES: Record<keyof EffectRules, "grant" | "rule"> = {
  duration: "rule", concentration: "rule", saves: "rule", conditions: "rule", changes: "grant", extraAction: "grant",
  endsWhen: "rule", reminders: "rule", reference: "rule",
};
export const EFFECT_RULES = Object.keys(RULES) as (keyof EffectRules)[];
export const EFFECT_GRANTS = EFFECT_RULES.filter(key => RULES[key] === "grant");

/** The rules alone, without what else a preset or a snapshot carries. */
export const rulesOf = <DC>(from: EffectRules<DC>): EffectRules<DC> =>
  Object.fromEntries(EFFECT_RULES.flatMap(key => from[key] === undefined ? [] : [[key, from[key]]]));

/** Whether an effect gives something that stays when its conditions are gone. */
export const grants = (rules: EffectRules<unknown>) => EFFECT_GRANTS.some(key => {
  const value = rules[key];
  return Array.isArray(value) ? value.length > 0 : !!value;
});

/** A phrase for each thing it gives. */
export const grantTexts = ({ changes, extraAction }: Pick<EffectRules, "changes" | "extraAction"> = {}) =>
  [...statChangeTexts(changes), ...(extraAction ? ["One more action a turn"] : [])];

/** Without null, which only an edit may use to switch it off. */
function damageTiming(value: unknown) {
  return record(value) && only(value, ["anchor", "boundary"]) && (value.anchor === "source" || value.anchor === "target")
    && (value.boundary === "start" || value.boundary === "end");
}

const endings = ["sourceDead", "sourceIncapacitated", "sourceConcentrationEnds"];

function invalidRule(input: Fields, override = false): string | undefined {
  if (input.duration !== undefined && !duration(input.duration)) return "duration";
  if (input.concentration !== undefined && typeof input.concentration !== "boolean") return "concentration";
  if (input.extraAction !== undefined && typeof input.extraAction !== "boolean") return "extraAction";
  if (input.reference !== undefined && !text(input.reference) && !(override && input.reference === null)) return "reference";
  if (input.conditions !== undefined && !list(input.conditions, c => record(c) && only(c, ["name", "dependsOn"])
    && isStandardCondition(c.name) && (c.dependsOn === undefined || isStandardCondition(c.dependsOn)))) return "conditions";
  if (input.changes !== undefined && !validStatChanges(input.changes)) return "changes";
  if (input.saves !== undefined && !list(input.saves, s => record(s)
    && only(s, ["anchor", "boundary", "ability", "dc", "onSuccess", "onFailure"])
    && timing(s) && validDC(s.dc) && ["str", "dex", "con", "int", "wis", "cha"].some(a => a === s.ability)
    && ["endRecipient", "endApplication", "manual"].some(outcome => outcome === s.onSuccess)
    && (s.onFailure === "continue" || s.onFailure === "manual"))) return "saves";
  if (input.endsWhen !== undefined && (!list(input.endsWhen, ending => endings.some(value => value === ending))
    || new Set(input.endsWhen as unknown[]).size !== (input.endsWhen as unknown[]).length)) return "endsWhen";
  if (input.reminders !== undefined && !list(input.reminders, r => record(r) && only(r, ["context", "text"])
    && ["apply", "start", "end", "damage", "active"].some(context => context === r.context)
    && text(r.text))) return "reminders";
}

function validGraph({ conditions = [] }: EffectRules) {
  return conditionImplications(conditions) !== null;
}

export function validateEffectPreset(input: unknown): WriteValidation<EffectPreset> {
  const labels = ["category", "glyph", "tint", "description"];
  if (!record(input) || !only(input, ["name", ...labels, "sources", "variants", "damageTiming", ...EFFECT_RULES])) {
    return invalid("", "Expected an effect preset.");
  }
  if (!text(input.name)) return invalid("name", "Enter a name.");
  for (const key of labels) {
    if (input[key] !== undefined && !text(input[key])) return invalid(key, "Expected non-empty text.");
  }
  if (input.sources !== undefined && !list(input.sources, s => record(s)
    && only(s, ["candidateId", "disambiguator", "reference"]) && text(s.candidateId)
    && (s.disambiguator === undefined || text(s.disambiguator))
    && (s.reference === undefined || text(s.reference)))) return invalid("sources", "Invalid source identity.");
  const issue = input.damageTiming !== undefined && !damageTiming(input.damageTiming) ? "damageTiming" : invalidRule(input);
  if (issue) return invalid(issue, "Invalid effect rule.");
  const keys = new Set<string>();
  if (input.variants !== undefined && !list(input.variants, variant => {
    if (!record(variant) || !only(variant, ["key", "name", "rules"]) || !text(variant.name)
      || typeof variant.key !== "string" || !text(variant.key) || keys.has(variant.key)) return false;
    keys.add(variant.key);
    return record(variant.rules) && only(variant.rules, EFFECT_RULES) && !invalidRule(variant.rules);
  })) return invalid("variants", "Expected named variants with distinct keys and valid rules.");

  const preset = input as unknown as EffectPreset;
  if (!validGraph(preset) || preset.variants?.some(v => !validGraph(v.rules))) {
    return invalid("conditions", "Check for duplicate conditions, missing parents or cycles.");
  }
  return { ok: true, value: preset };
}

function definedFields<T extends object>(fields: T) {
  const copy = { ...fields };
  for (const key in copy) {
    if (copy[key] === undefined) delete copy[key];
  }
  return copy;
}

/** Resolve one recipient. Preserve the imposed graph and record suppressions separately. */
export function resolveEffectSnapshot(
  input: unknown,
  { variantKey, overrides = {}, context = {} }: {
    variantKey?: string; overrides?: unknown; context?: EffectContext;
  } = {},
): WriteValidation<EffectSnapshot> {
  const result = validateEffectPreset(input);
  if (!result.ok) return result;
  const { variants, ...preset } = result.value;
  const variant = variants?.find(v => v.key === variantKey);
  if (variantKey !== undefined && !variant) return invalid("variantKey", "Unknown variant.");
  if (!record(overrides) || !only(overrides, [...EFFECT_RULES, "suppress", "damageTiming"])) {
    return invalid("overrides", "Expected effect rule overrides.");
  }
  const issue = overrides.damageTiming != null && !damageTiming(overrides.damageTiming) ? "damageTiming" : invalidRule(overrides, true);
  if (issue) return invalid(`overrides.${issue}`, "Invalid override.");
  const { suppress = [], ...changes } = overrides as EffectOverrides;
  const { duration: clock = { kind: "manual" }, conditions = [], concentration = false,
    saves = [], sources = [], reference, damageTiming: damage, ...details } = {
      ...definedFields(preset), ...definedFields(variant?.rules ?? {}), ...definedFields(changes),
    };
  const implications = conditionImplications(conditions);
  if (!implications) return invalid("overrides.conditions", "Invalid condition dependencies.");
  if (!list(suppress, isStandardCondition) || new Set(suppress).size !== suppress.length
    || suppress.some(name => !conditions.some(c => c.name === name))) {
    return invalid("overrides.suppress", "Select imposed conditions only.");
  }
  const resolved = saves.map(save => ({ ...save, dc: resolveDC(save.dc, context) }));
  if (resolved.some(save => save.dc !== null && !positive(save.dc))) {
    return invalid("saves", "Expected a positive integer DC.");
  }
  const snapshot: EffectSnapshot = {
    ...details, sources, conditions, concentration, saves: resolved, suppress, implications,
    ...(reference && { reference }),
    ...(damage && { damageTiming: damage }),
    ...(variant && { variant: { key: variant.key, name: variant.name } }),
    duration: clock.kind === "minutes" ? { ...clock, kind: "rounds", count: clock.count * 10 } : clock,
  };
  return { ok: true, value: structuredClone(snapshot) };
}
