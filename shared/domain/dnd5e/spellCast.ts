import type { EffectDuration, EffectRules } from "../../DTO/effects/types.js";
import type { WriteIssue, WriteValidation } from "../writeValidation.js";
import { isStandardCondition, type StandardCondition } from "./effects/conditionRules.js";
import { validateEffectPreset } from "./effects/spec.js";

/**
 * What casting a spell does and what it leaves, as data: `dnd5e.spells.cast_rules`. The import derives it, and
 * homebrew uses the same fields. What does not fit is a reminder on the effect or stays with the table.
 */
export interface SpellCast {
  /** In order. Empty when a cast has nothing to record, as with a teleport. */
  steps: CastStep[];
  effect?: SpellEffect;
}

/** Some targets, at most one test, and what happens. A second attack or save is a second step. */
export interface CastStep {
  /** Absent for the cast alone. A step that also comes back later names "cast" beside the other moments. */
  when?: Moment[];
  targets: CastTargets;
  test: CastTest | null;
  results: CastResult[];
}

export type CastTargets =
  | { who: "self" }
  /** Those the spell's effect is on already. */
  | { who: "affected" }
  | {
    who: "creatures";
    /** How many can be chosen. Null when the area, or whoever sets the step off, decides. */
    count: Growing | null;
    /** `count` darts, rays or beams. One creature can take several, each with its own test and roll. */
    repeat?: true;
    /** Only creatures of these types, in lower case. */
    creatureTypes?: string[];
  };

/**
 * One outcome for every test: a hit, a failed save and HP at or under the limit all count as `landed`.
 * Anyone can choose to fail a save, so a willing target of a spell for the unwilling is marked as failed.
 */
export type CastTest =
  | { kind: "attack"; reach: "melee" | "ranged" }
  | { kind: "save"; ability: CastAbility }
  | { kind: "hp"; atMost: number };

/** `resisted`: a miss, a successful save or more HP than the limit. Without a test everything is `always`. */
export type CastResult = { on: "always" | "landed" | "resisted" } & (
  /** The caster picks one of several types. `half`: a target that resists takes half of it. */
  | { kind: "damage"; damageTypes: string[]; amount: Amount; half?: true }
  /** `shared`: one amount, divided among the targets. `byHand`: something outside the spell sets it. */
  | { kind: "heal" | "tempHp"; amount: Amount | "full" | "byHand"; shared?: true }
  | { kind: "life"; becomes: "stable" | "alive" | "dead" }
  /** Leaves the spell's effect. `variant` is the key of the part it leaves. Without one the table picks, if there are any. */
  | { kind: "effect"; variant?: string }
  /** Ends these conditions, or one of them. Without a list it ends an effect that the table picks. */
  | { kind: "end"; conditions?: StandardCondition[]; one?: true }
);

export interface Amount {
  dice?: Growing & { sides: number };
  flat?: Growing;
  /** Adds the caster's spellcasting ability modifier. */
  modifier?: true;
}

/** A number and what each slot level above the spell's own adds. A cantrip adds it at character levels 5, 11 and 17. */
export interface Growing {
  base: number;
  perLevel?: number;
}

/** What stays on a creature. Whether it takes concentration is the spell's own field. */
export interface SpellEffect extends SpellEffectRules {
  duration: EffectDuration;
  /** Parts or choices of the effect. Each replaces the fields it names. */
  variants?: { key: string; name: string; rules: SpellEffectRules & NoConcentration }[];
  /** What a higher slot changes, from that slot level up to the next entry. */
  bySlot?: ({ from: number; duration?: EffectDuration } & NoConcentration)[];
}

export type SpellEffectRules = Pick<EffectRules, "duration" | "conditions" | "saves" | "endsWhen" | "reminders">;
/** Only switches it off. */
interface NoConcentration { concentration?: false }

export const CAST_ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
export type CastAbility = typeof CAST_ABILITIES[number];

/** `enters`: a creature comes into the area or the area comes over it. `trigger`: another moment the text names. */
export const MOMENTS = [
  "cast", "enters", "targetTurnStart", "targetTurnEnd", "casterTurnStart", "casterTurnEnd",
  "action", "bonusAction", "reaction", "trigger",
] as const;
export type Moment = typeof MOMENTS[number];

const LIMITS = { steps: 10, list: 20, name: 64, number: 9999 } as const;

type Check = (value: unknown, path: string) => WriteIssue[];
type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const at = (path: string, key: string | number) => path ? `${path}.${key}` : String(key);
const when = (ok: boolean, path: string, message: string): WriteIssue[] => ok ? [] : [{ path, message }];

const optional = (check: Check): Check => (value, path) => value === undefined ? [] : check(value, path);
const nullable = (check: Check): Check => (value, path) => value === null ? [] : check(value, path);
const oneOf = (...values: readonly unknown[]): Check => (value, path) =>
  when(values.includes(value), path, `Expected one of: ${values.join(", ")}.`);
const whole = (min: number): Check => (value, path) =>
  when(typeof value === "number" && Number.isInteger(value) && value >= min && value <= LIMITS.number, path,
    `Expected a whole number from ${min} to ${LIMITS.number}.`);
const list = (check: Check, min: number, max: number = LIMITS.list): Check => (value, path) =>
  !Array.isArray(value) || value.length < min || value.length > max
    ? [{ path, message: Array.isArray(value) && value.length < min ? "Choose at least one." : `Expected ${min} to ${max} entries.` }]
    : Array.from(value as unknown[], (entry, index) => check(entry, at(path, index))).flat();
/** Every field is named, and a field that is not named is refused. */
const object = (fields: Record<string, Check>, rule?: (value: Fields, path: string) => WriteIssue[]): Check => (value, path) => {
  if (!isRecord(value)) return [{ path, message: "Expected an object." }];
  const issues = [
    ...Object.keys(value).filter(key => !Object.hasOwn(fields, key)).map(key => ({ path: at(path, key), message: "Unknown field." })),
    ...Object.entries(fields).flatMap(([key, check]) => check(value[key], at(path, key))),
  ];
  return issues.length > 0 ? issues : rule?.(value, path) ?? [];
};
/** The fields that go with each value of `key`. */
const variants = (key: string, shapes: Record<string, Check>): Check => (value, path) => {
  if (!isRecord(value)) return [{ path, message: "Expected an object." }];
  const name = value[key];
  return typeof name === "string" && Object.hasOwn(shapes, name)
    ? shapes[name](value, path)
    : [{ path: at(path, key), message: `Expected one of: ${Object.keys(shapes).join(", ")}.` }];
};

const flag = optional(oneOf(true));
const names = list((value, path) => when(typeof value === "string" && value !== "" && value.length <= LIMITS.name && value === value.trim().toLowerCase(),
  path, `Expected a trimmed lower-case name of at most ${LIMITS.name} characters.`), 1);
const conditions = list((value, path) => when(isStandardCondition(value), path, "Expected a standard condition."), 1);
const growing = (min: number, more: Record<string, Check> = {}) => object({ base: whole(min), perLevel: optional(whole(1)), ...more });

const targets = variants("who", {
  self: object({ who: oneOf("self") }),
  affected: object({ who: oneOf("affected") }),
  creatures: object({
    who: oneOf("creatures"), count: nullable(growing(1)), repeat: flag, creatureTypes: optional(names),
  }, (value, path) => when(!value.repeat || value.count !== null, at(path, "repeat"), "Only a counted number of targets can repeat.")),
});

const test = variants("kind", {
  attack: object({ kind: oneOf("attack"), reach: oneOf("melee", "ranged") }),
  save: object({ kind: oneOf("save"), ability: oneOf(...CAST_ABILITIES) }),
  hp: object({ kind: oneOf("hp"), atMost: whole(1) }),
});

const amount = object({ dice: optional(growing(1, { sides: whole(2) })), flat: optional(growing(0)), modifier: flag },
  (value, path) => when(Object.keys(value).length > 0, path, "Expected dice, a number or the modifier."));
const recovery: Check = (value, path) => value === "full" || value === "byHand" ? [] : amount(value, path);

const base = { on: oneOf("always", "landed", "resisted") };
const recover = object({ ...base, kind: oneOf("heal", "tempHp"), amount: recovery, shared: flag },
  (value, path) => when(!value.shared || isRecord(value.amount), at(path, "shared"), "Only an amount can be shared."));
const result = variants("kind", {
  damage: object({ ...base, kind: oneOf("damage"), damageTypes: names, amount, half: flag },
    (value, path) => when(!value.half || value.on === "landed", at(path, "half"), "Only damage that lands can be halved.")),
  heal: recover,
  tempHp: recover,
  effect: object({ ...base, kind: oneOf("effect"),
    variant: optional((value, path) => when(typeof value === "string" && value !== "", path, "Expected the key of a variant.")) }),
  end: object({ ...base, kind: oneOf("end"), conditions: optional(conditions), one: flag },
    (value, path) => when(!value.one || value.conditions !== undefined, at(path, "one"), "Name the conditions to choose from.")),
  life: object({ ...base, kind: oneOf("life"), becomes: oneOf("stable", "alive", "dead") }),
});

const moments: Check = (value, path) => {
  const issues = list(oneOf(...MOMENTS), 1)(value, path);
  const named = value as unknown[];
  return issues.length > 0 ? issues
    : when(new Set(named).size === named.length && !(named.length === 1 && named[0] === "cast"), path, "Name each moment once, and leave out the cast alone.");
};

const step = object({
  when: optional(moments), targets, test: nullable(test), results: list(result, 0),
}, (value, path) => {
  const { test: asked, results } = value as unknown as CastStep;
  if (asked === null && results.length === 0) return [{ path: at(path, "results"), message: "A step needs a test or a result." }];
  return results.flatMap((entry, index) => asked === null
    ? when(entry.on === "always", at(at(at(path, "results"), index), "on"), "A result needs a test to depend on.")
    : when(!(entry.kind === "damage" && entry.half && asked.kind === "hp"), at(at(at(path, "results"), index), "half"), "Hit Points decide the whole amount."));
});

/** The rules as the effect engine checks them, under the paths of this format. */
const engine = (rules: unknown, path: string) => {
  const checked = validateEffectPreset({ name: "Effect", ...rules as object });
  return checked.ok ? [] : checked.issues.map(issue => ({ ...issue, path: at(path, issue.path) }));
};
const anything: Check = () => [];
const rules = { duration: optional(anything), conditions: optional(anything), saves: optional(anything), endsWhen: optional(anything), reminders: optional(anything) };
const off = optional(oneOf(false));

const effect = object({
  ...rules,
  duration: (value, path) => when(value !== undefined, path, "Say how long it lasts."),
  variants: optional(list(object({ key: anything, name: anything, rules: object({ ...rules, concentration: off }) }), 1)),
  bySlot: optional(list(object({ from: whole(2), duration: optional(anything), concentration: off }), 1, 8)),
}, ({ bySlot, ...value }, path) => {
  const bands = (bySlot ?? []) as NonNullable<SpellEffect["bySlot"]>;
  return [
    ...engine(value, path),
    ...bands.flatMap(({ from, duration }, index) => [
      ...when(from <= 9 && (index === 0 || from > bands[index - 1].from), at(at(at(path, "bySlot"), index), "from"), "Expected rising slot levels up to 9."),
      ...engine({ duration }, at(at(path, "bySlot"), index)),
    ]),
  ];
});

const cast = object({ steps: list(step, 0, LIMITS.steps), effect: optional(effect) }, (value, path) => {
  const { steps, effect: left } = value as unknown as SpellCast;
  const nobody = steps.flatMap(({ targets: { who } }, index) =>
    when(left !== undefined || who !== "affected", at(at(at(at(path, "steps"), index), "targets"), "who"), "Without an effect nobody is under it."));
  return [...nobody, ...steps.flatMap((entry, index) => entry.results.flatMap((found, place) => {
    if (found.kind !== "effect") return [];
    const here = at(at(at(at(path, "steps"), index), "results"), place);
    return left === undefined ? [{ path: here, message: "The spell has no effect to leave." }]
      : when(found.variant === undefined || left.variants?.some(({ key }) => key === found.variant) === true, at(here, "variant"), "Unknown variant.");
  }))];
});

/** Refuses any field, kind or combination the format does not name, and reports every problem by input path. */
export function validateSpellCast(input: unknown, path = ""): WriteValidation<SpellCast> {
  const issues = cast(input, path);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as SpellCast };
}
