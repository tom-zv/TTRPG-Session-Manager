import type { EffectDuration, EffectRules } from "../../DTO/effects/types.js";
import { at, isRecord, list, nullable, object, oneOf, optional, variants, when, whole, type Check } from "../shapeChecks.js";
import { isStandardCondition, type StandardCondition } from "./effects/conditionRules.js";
import { validateEffectPreset } from "./effects/spec.js";

/**
 * What a use does and what it leaves, as data: one format for whatever owns it. The words here are a spell's, whose cast
 * is its use. What does not fit is the note, for resolving it, or a reminder on the effect, for later.
 */
export interface UseRules {
  /** In order. Empty when a use has nothing to record, as with a teleport. */
  steps: UseStep[];
  effect?: LastingEffect;
  /** What the table must know to resolve the use and the steps cannot say. Shown with the steps, at the use and later. */
  note?: string;
}

/** Some targets, at most one test, and what happens. A second attack or save is a second step. */
export interface UseStep {
  /** Absent for the use alone. A step that also comes back later names "cast" beside the other moments. */
  when?: Moment[];
  /** Of a later step that belongs to one part of the effect: the key of that variant. Only those under that part are in it. */
  part?: string;
  targets: UseTargets;
  test: UseTest | null;
  results: UseResult[];
  /** Filled in when a creature's action is read: what its text prints for this save. No stored rules have it. */
  dc?: number;
}

export type UseTargets =
  | { who: "self" }
  /** Those the spell's effect is on already. In an extra of another use: whoever that one landed on. */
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
export type UseTest =
  | { kind: "attack"; reach: "melee" | "ranged" }
  | { kind: "save"; ability: UseAbility; ignoreCover?: true }
  | { kind: "hp"; atMost: number };

/** `resisted`: a miss, a successful save or more HP than the limit. Without a test everything is `always`. */
export type UseResult = {
  on: "always" | "landed" | "resisted";
  /** What it takes beside the outcome, to be read after "if": "it is Large or smaller". Off until the table says so. */
  if?: string;
} & (
  /** The caster picks one of several types. `half`: a target that resists takes half of it. */
  | { kind: "damage"; damageTypes: string[]; amount: Amount; half?: true }
  /** `shared`: one amount, divided among the targets. `byHand`: something outside the spell sets it. */
  | { kind: "heal" | "tempHp"; amount: Amount | "full" | "byHand"; shared?: true }
  | { kind: "life"; becomes: "stable" | "alive" | "dead" }
  /** Leaves the spell's effect. `variant` is the key of the part it leaves. Without one it is the effect itself, or a variant the table picks. */
  | { kind: "effect"; variant?: string }
  /** Ends these conditions, or one of them. Without a list it ends an effect that the table picks. `own`: the effect that this later step belongs to. */
  | { kind: "end"; conditions?: StandardCondition[]; one?: true; own?: true }
  /** Gives the user one more action on this turn. */
  | { kind: "extraAction" }
);

export const USE_ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
export type UseAbility = typeof USE_ABILITIES[number];

export interface Amount {
  /** `orSides`: a bigger die that takes its place at times. The spell's note says when. */
  dice?: Growing & { sides: number; orSides?: number };
  flat?: Growing;
  /** A spell's: adds the caster's spellcasting ability modifier. */
  modifier?: true;
  /** A feature's: the dice its card shows, or its one plain number where it shows none, in place of dice and a number of its own. */
  printed?: true;
  /** A feature's: numbers of its holder, added to the rest. */
  plus?: AddedNumber[];
  /** A feature's, where its text says so: all that is added up, dice aside, counts as at least 1. */
  atLeast?: 1;
  /** A feature's minimum after the dice and modifiers have been added together. */
  minimumTotal?: 1;
}

/** An ability is its modifier. The class is the one the feature is held by, never the character. */
export const ADDED_NUMBERS = ["classLevel", "proficiency", ...USE_ABILITIES] as const;
export interface AddedNumber {
  of: typeof ADDED_NUMBERS[number];
  /** Absent: once. 0.5 is half of it, rounded down. */
  times?: number;
}

/** A number and what each slot level above the spell's own adds. A cantrip adds it at character levels 5, 11 and 17. */
export interface Growing {
  base: number;
  perLevel?: number;
  /** A feature's that is paid with a slot, whose `base` is for a level 1 slot: the most it grows to. */
  most?: number;
}

/** What stays on a creature. Whether it takes concentration is the owner's to say. */
export interface LastingEffect extends LastingRules {
  duration: EffectDuration;
  /** Parts or choices of the effect. Each replaces the fields it names. A spell's can also switch its concentration off. */
  variants?: { key: string; name: string; rules: LastingRules & { concentration?: false } }[];
  /** It ends on a creature that has used up its temporary Hit Points. */
  endsWithoutTempHp?: true;
  /** What is left of its temporary Hit Points goes when it ends. */
  losesTempHp?: true;
  /** What the table does once it has ended and no step can say. */
  afterwards?: string;
}

/** The part of an effect that lies on a creature, without what its owner says about slots and its end. */
export function lyingRules({ bySlot: _bySlot, shows: _shows, endsWithoutTempHp: _spent, losesTempHp: _left, afterwards: _afterwards, ...rules }: LastingEffect & { bySlot?: unknown; shows?: unknown }) {
  return rules;
}

export type LastingRules = Pick<EffectRules, "duration" | "conditions" | "changes" | "extraAction" | "saves" | "endsWhen" | "reminders">;

/**
 * `enters`: a creature comes into the area or the area comes over it. `trigger`: another moment the text names.
 * `saveFails`: a repeated save against the effect failed. `ends`: the spell has ended on a creature, and this follows.
 */
export const MOMENTS = [
  "cast", "enters", "targetTurnStart", "targetTurnEnd", "casterTurnStart", "casterTurnEnd",
  "action", "bonusAction", "reaction", "trigger", "saveFails", "ends",
] as const;
export type Moment = typeof MOMENTS[number];
/** While the spell lasts, or right after it. Its steps are opened from the active effect that the cast left, or from the notice that it ended. */
export type LaterMoment = Exclude<Moment, "cast">;
export const LATER_MOMENTS = MOMENTS.filter((moment): moment is LaterMoment => moment !== "cast");

const LIMITS = { steps: 10, name: 64, note: 300, condition: 100 } as const;

type Fields = Record<string, Check>;
const flag = optional(oneOf(true));
const names = list((value, path) => when(typeof value === "string" && value !== "" && value.length <= LIMITS.name && value === value.trim().toLowerCase(),
  path, `Expected a trimmed lower-case name of at most ${LIMITS.name} characters.`), 1);
const conditions = list((value, path) => when(isStandardCondition(value), path, "Expected a standard condition."), 1);

const test = variants("kind", {
  attack: object({ kind: oneOf("attack"), reach: oneOf("melee", "ranged") }),
  save: object({ kind: oneOf("save"), ability: oneOf(...USE_ABILITIES), ignoreCover: flag }),
  hp: object({ kind: oneOf("hp"), atMost: whole(1) }),
});

const moments: Check = (value, path) => {
  const issues = list(oneOf(...MOMENTS), 1)(value, path);
  const named = value as unknown[];
  return issues.length > 0 ? issues
    : when(new Set(named).size === named.length && !(named.length === 1 && named[0] === "cast"), path, "Name each moment once, and leave out the cast alone.");
};

/** The rules as the effect engine checks them, under the paths of this format. */
export const engineIssues = (rules: unknown, path: string) => {
  const checked = validateEffectPreset({ name: "Effect", ...rules as object });
  return checked.ok ? [] : checked.issues.map(issue => ({ ...issue, path: at(path, issue.path) }));
};
const anything: Check = () => [];
const rules = { duration: optional(anything), conditions: optional(anything), changes: optional(anything), extraAction: optional(anything), saves: optional(anything), endsWhen: optional(anything), reminders: optional(anything) };

const note: Check = (value, path) => when(typeof value === "string" && value !== "" && value.length <= LIMITS.note && value === value.trim(),
  path, `Expected a trimmed text of 1 to ${LIMITS.note} characters.`);

/** What only one kind of owner can say, by the part of the format it adds to. */
export interface OwnFields { growing: Fields; amount: Fields; effect: Fields; variantRules: Fields }

/** The fields of a use's rules with the owner's own, and what has to fit between them. Every problem is named by its input path. */
export function rulesFormat(own: OwnFields): { fields: Fields; fit: Check; fitExtra: Check } {
  const growing = (min: number, more: Fields = {}) => object({ base: whole(min), ...own.growing, ...more });

  const targets = variants("who", {
    self: object({ who: oneOf("self") }),
    affected: object({ who: oneOf("affected") }),
    creatures: object({
      who: oneOf("creatures"), count: nullable(growing(1)), repeat: flag, creatureTypes: optional(names),
    }, (value, path) => when(!value.repeat || value.count !== null, at(path, "repeat"), "Only a counted number of targets can repeat.")),
  });

  const amount = object({ dice: optional(growing(1, { sides: whole(2), orSides: optional(whole(3)) })), flat: optional(growing(0)), ...own.amount },
    (value, path) => {
      const { dice } = value as Amount;
      return [...when(Object.keys(value).length > 0, path, "Expected dice, a number or what is added to it."),
        ...when(dice?.orSides === undefined || dice.orSides > dice.sides, at(at(path, "dice"), "orSides"), "Expected a bigger die.")];
    });
  const recovery: Check = (value, path) => value === "full" || value === "byHand" ? [] : amount(value, path);

  const condition: Check = (value, path) => when(typeof value === "string" && value !== "" && value.length <= LIMITS.condition && value === value.trim(),
    path, `Expected a trimmed text of 1 to ${LIMITS.condition} characters.`);
  const base = { on: oneOf("always", "landed", "resisted"), if: optional(condition) };
  const variant = optional((value, path) => when(typeof value === "string" && value !== "", path, "Expected the key of a variant."));
  const recover = object({ ...base, kind: oneOf("heal", "tempHp"), amount: recovery, shared: flag },
    (value, path) => when(!value.shared || isRecord(value.amount), at(path, "shared"), "Only an amount can be shared."));
  const result = variants("kind", {
    damage: object({ ...base, kind: oneOf("damage"), damageTypes: names, amount, half: flag },
      (value, path) => when(!value.half || value.on === "landed", at(path, "half"), "Only damage that lands can be halved.")),
    heal: recover,
    tempHp: recover,
    effect: object({ ...base, kind: oneOf("effect"), variant }),
    end: object({ ...base, kind: oneOf("end"), conditions: optional(conditions), one: flag, own: flag },
      (value, path) => [...when(!value.one || value.conditions !== undefined, at(path, "one"), "Name the conditions to choose from."),
        ...when(!value.own || value.conditions === undefined, at(path, "own"), "It ends as a whole, so name no conditions.")]),
    life: object({ ...base, kind: oneOf("life"), becomes: oneOf("stable", "alive", "dead") }),
    extraAction: object({ ...base, kind: oneOf("extraAction") }),
  });

  const step = object({
    when: optional(moments), part: variant, targets, test: nullable(test), results: list(result, 0),
  }, (value, path) => {
    const { test: asked, results } = value as unknown as UseStep;
    if (asked === null && results.length === 0) return [{ path: at(path, "results"), message: "A step needs a test or a result." }];
    const given = results.findIndex(({ kind }) => kind === "extraAction");
    if (given >= 0 && (value as unknown as UseStep).targets.who !== "self") return [{ path: at(at(path, "results"), given), message: "Only the user gets another action." }];
    return results.flatMap((entry, index) => asked === null
      ? when(entry.on === "always", at(at(at(path, "results"), index), "on"), "A result needs a test to depend on.")
      : when(!(entry.kind === "damage" && entry.half && asked.kind === "hp"), at(at(at(path, "results"), index), "half"), "Hit Points decide the whole amount."));
  });

  const effect = object({
    ...rules,
    duration: (value, path) => when(value !== undefined, path, "Say how long it lasts."),
    variants: optional(list(object({ key: anything, name: anything, rules: object({ ...rules, ...own.variantRules }) }), 1)),
    endsWithoutTempHp: flag, losesTempHp: flag, afterwards: optional(note), ...own.effect,
  }, (value, path) => engineIssues(lyingRules(value as unknown as LastingEffect), path));

  const fit = (extra: boolean): Check => (value, path) => {
    const { steps, effect: left } = value as unknown as UseRules;
    const nobody = steps.flatMap(({ targets: { who } }, index) =>
      when(extra || left !== undefined || who !== "affected", at(at(at(at(path, "steps"), index), "targets"), "who"), "Without an effect nobody is under it."));
    // Later steps and the words for the end are opened from what the first moment left.
    const lies = steps.some(({ when: moments = ["cast"], results }) => moments.includes("cast") && results.some(({ kind }) => kind === "effect"));
    const unreached = lies ? [] : [
      ...steps.flatMap(({ when: moments }, index) => when(!moments?.some(moment => moment !== "cast"), at(at(at(path, "steps"), index), "when"),
        `Step ${index + 1} comes later, so a step at the start has to leave an effect first.`)),
      ...when(left?.afterwards === undefined, at(at(path, "effect"), "afterwards"), "This is told when the effect ends, so a step at the start has to leave the effect first."),
    ];
    const known = (key: string | undefined) => key === undefined || left?.variants?.some(variant => variant.key === key) === true;
    // Where a result names its part, nobody is asked for another one. What a later step leaves has no later steps of its own.
    const namedBy = (among: readonly UseStep[]) => new Set(among.flatMap(({ results }) => results.flatMap(result => result.kind === "effect" && result.variant !== undefined ? [result.variant] : [])));
    const atStart = namedBy(steps.filter(({ when: moments = ["cast"] }) => moments.includes("cast"))), asked = namedBy(steps).size === 0;
    const parts = steps.flatMap(({ when: moments = ["cast"], part }, index) => part === undefined ? []
      : when(known(part) && !moments.includes("cast") && (asked || atStart.has(part)), at(at(at(path, "steps"), index), "part"), "Only a later step belongs to a part, and to one that a step at the start leaves."));
    return [...nobody, ...unreached, ...parts, ...steps.flatMap((entry, index) => entry.results.flatMap((found, place) => {
      const here = at(at(at(at(path, "steps"), index), "results"), place);
      // By then the effect has to be there still.
      if (found.kind === "end" && found.own) return when(!!entry.when && !entry.when.some(moment => moment === "cast" || moment === "ends"), at(here, "own"), "Only a step while the effect lasts can end it.");
      if (found.kind !== "effect") return [];
      return left === undefined ? [{ path: here, message: "There is no effect to leave." }]
        : when(known(found.variant), at(here, "variant"), "Unknown variant.");
    }))];
  };
  return {
    fields: { steps: list(step, 0, LIMITS.steps), effect: optional(effect), note: optional(note) },
    fit: fit(false),
    // Those under the effect are whoever the use it goes with landed on.
    fitExtra: fit(true),
  };
}
