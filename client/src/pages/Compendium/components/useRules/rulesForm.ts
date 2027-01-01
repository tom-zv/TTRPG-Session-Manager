import { USE_ABILITIES, type AddedNumber, type Amount, type Growing, type Moment, type UseResult, type UseStep, type UseTest } from "shared/domain/dnd5e/useRules.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { EffectDuration } from "shared/DTO/effects/types.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { amountText } from "shared/domain/dnd5e/useRulesText.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import type { EditedEffect, EditedRules, RulesEdit } from "./RulesEdit.js";

// One step of a use as its editor holds it: every field flat, numbers and rolls as typed. `formToStep` builds the
// step, and the shared validator of its owner alone decides whether it can be saved: text that says nothing becomes a
// value it refuses.

type TestChoice = "none" | "attack.melee" | "attack.ranged" | `save.${Extract<UseTest, { kind: "save" }>["ability"]}` | "hp";

/** All fields of all kinds of result, so another kind keeps what was typed. */
export interface ResultForm {
  on: UseResult["on"];
  kind: UseResult["kind"];
  damageTypes: string[];
  /** "8d6", "2d8 + modifier", "20"; for healing also "all" or "by hand", and for a feature "printed", "half level", "1d6 + Wisdom", "Wisdom, at least 1". */
  amount: string;
  /** What each level adds: "1d6", "5". */
  growth: string;
  half: boolean;
  shared: boolean;
  /** The effect's part, or "" to let the table pick. */
  variant: string;
  conditions: StandardCondition[];
  one: boolean;
  own: boolean;
  /** What it takes beside the outcome, or "". */
  condition: string;
  becomes: Extract<UseResult, { kind: "life" }>["becomes"];
}

export interface StepForm {
  when: Moment[];
  /** The effect's part that a later step belongs to, or "" for all of it. */
  part: string;
  who: "self" | "creatures" | "area" | "affected";
  count: string;
  growth: string;
  repeat: boolean;
  creatureTypes: string[];
  test: TestChoice;
  atMost: string;
  results: ResultForm[];
}

const BLANK_RESULT: ResultForm = {
  on: "always", kind: "damage", damageTypes: [], amount: "", growth: "", half: false, shared: false, variant: "", conditions: [], one: false, own: false, condition: "", becomes: "stable",
};
const BLANK_STEP: StepForm = { when: ["cast"], part: "", who: "creatures", count: "1", growth: "", repeat: false, creatureTypes: [], test: "none", atMost: "", results: [] };

export const newResult = (test: TestChoice): ResultForm => ({ ...BLANK_RESULT, on: test === "none" ? "always" : "landed" });

/** The common shapes a new step starts from. */
export const STEP_SHAPES: Record<"attack" | "save" | "healing" | "effect", StepForm> = {
  attack: { ...BLANK_STEP, test: "attack.ranged", results: [newResult("attack.ranged")] },
  save: { ...BLANK_STEP, who: "area", test: "save.dex", results: [{ ...newResult("save.dex"), half: true }] },
  healing: { ...BLANK_STEP, results: [{ ...BLANK_RESULT, kind: "heal" }] },
  effect: { ...BLANK_STEP, results: [{ ...BLANK_RESULT, kind: "effect" }] },
};

/** For a creature's action, whose text already gives the damage: its steps say what is left. */
export const shapesFor = (owner: RulesEdit["owner"]): typeof STEP_SHAPES => owner !== "creature" ? STEP_SHAPES : {
  ...STEP_SHAPES,
  attack: { ...BLANK_STEP, test: "attack.melee", results: [{ ...newResult("attack.melee"), kind: "effect" }] },
  save: { ...BLANK_STEP, who: "area", test: "save.dex", results: [{ ...newResult("save.dex"), kind: "effect" }] },
};

export const canHalve = (test: TestChoice, { kind, on }: Pick<ResultForm, "kind" | "on">) =>
  kind === "damage" && on === "landed" && test !== "none" && test !== "hp";

// ─── Rolls and numbers ────────────────────────────────────────────────────────

/** An empty field is no number, which the validator refuses where one is needed. */
const toNumber = (text: string) => text.trim() ? Number(text) : NaN;
const growing = (base: string, growth: string): Growing => ({ base: toNumber(base), ...(growth.trim() && { perLevel: toNumber(growth) }) });

interface Roll { count?: number; sides?: number; orSides?: number; flat?: number; modifier?: true; printed?: true; plus?: AddedNumber[]; atLeast?: 1; minimumTotal?: 1 }

/** "level", "half class level", "4 × level", "Wisdom modifier", "con", "Proficiency Bonus". */
function readAdded(term: string): AddedNumber | undefined {
  const [, half, times, name] = /^(?:(half)\s+|(\d+)\s*[x×*]\s*)?(\S.*)$/.exec(term) ?? [];
  if (!name) return undefined;
  const of = /^(?:class )?level$/.test(name) ? "classLevel" : /^proficiency(?: bonus)?$/.test(name) ? "proficiency"
    : USE_ABILITIES.find(ability => [ability, ABILITY_NAMES[ability].toLowerCase()].includes(name.replace(/ mod(?:ifier)?$/, "")));
  return of && { of, ...(half ? { times: 0.5 } : times && Number(times) !== 1 && { times: Number(times) }) };
}

/** "2d8 + 3 + modifier", "1d8 or 1d12" or "Wisdom modifier (at least 1)", in its parts, each at most once. Undefined when it says anything else. */
function readRoll(text: string): Roll | undefined {
  const roll: Roll = {};
  let sum = text.toLowerCase().trim();
  // Keep both minimums for validation, whichever was entered last.
  for (;;) {
    const suffix = /,?\s*(\(minimum total 1\)|\(at least 1\)|\bat least 1)$/.exec(sum);
    if (!suffix) break;
    const field = suffix[1] === "(minimum total 1)" ? "minimumTotal" : "atLeast";
    if (roll[field]) return undefined;
    roll[field] = 1;
    sum = sum.slice(0, suffix.index).trimEnd();
  }
  for (const part of sum.split("+")) {
    const term = part.trim();
    const [, count, sides, or, orSides] = /^(\d*)d(\d+)(?: or (\d*)d(\d+))?$/.exec(term) ?? [];
    if (sides && roll.sides === undefined && (!orSides || count === or)) Object.assign(roll, { count: Number(count || 1), sides: Number(sides), ...(orSides && { orSides: Number(orSides) }) });
    else if (/^\d+$/.test(term) && roll.flat === undefined) roll.flat = Number(term);
    else if (/^mod(ifier)?$/.test(term) && !roll.modifier) roll.modifier = true;
    else if (/^printed(?: amount)?$/.test(term) && !roll.printed) roll.printed = true;
    else {
      const added = readAdded(term);
      if (!added) return undefined;
      roll.plus = [...roll.plus ?? [], added];
    }
  }
  return roll;
}

/** An amount that cannot be read is an empty one, and growth that does not fit it is no number. */
function readAmount(text: string, growth: string): Amount {
  const roll = readRoll(text);
  if (!roll) return {};
  const more = growth.trim() ? readRoll(growth) : {};
  const added = !more || more.modifier || more.printed || more.plus || more.atLeast || more.minimumTotal || more.sides !== undefined && more.sides !== roll.sides ? { count: NaN, flat: NaN } : more;
  const perLevel = (value: number | undefined) => value === undefined ? {} : { perLevel: value };
  return {
    ...(roll.count !== undefined && roll.sides !== undefined && { dice: { base: roll.count, sides: roll.sides, ...(roll.orSides !== undefined && { orSides: roll.orSides }), ...perLevel(added.count) } }),
    ...((roll.flat ?? added.flat) !== undefined && { flat: { base: roll.flat ?? 0, ...perLevel(added.flat) } }),
    ...(roll.modifier && { modifier: true as const }), ...(roll.printed && { printed: true as const }), ...(roll.plus && { plus: roll.plus }), ...(roll.atLeast && { atLeast: roll.atLeast }),
    ...(roll.minimumTotal && { minimumTotal: roll.minimumTotal }),
  };
}

export const WHOLE = "all";
export const BY_HAND = "by hand";
/** The dice of the feature's card. */
export const PRINTED = "printed";
export const isWord = (amount: string) => [WHOLE, BY_HAND].includes(amount.trim().toLowerCase());

// ─── Step ↔ form ──────────────────────────────────────────────────────────────

function resultToForm(result: UseResult): ResultForm {
  const form = { ...BLANK_RESULT, on: result.on, kind: result.kind, condition: result.if ?? "" };
  switch (result.kind) {
    case "damage":
    case "heal":
    case "tempHp": {
      const { amount } = result;
      return {
        ...form,
        amount: amount === "full" ? WHOLE : amount === "byHand" ? BY_HAND : amountText(amount).replace("printed amount", PRINTED),
        growth: typeof amount === "object" ? amountText(amount, "perLevel") : "",
        ...(result.kind === "damage" ? { damageTypes: result.damageTypes, half: result.half === true } : { shared: result.shared === true }),
      };
    }
    case "effect": return { ...form, variant: result.variant ?? "" };
    case "end": return { ...form, conditions: result.conditions ?? [], one: result.one === true, own: result.own === true };
    case "life": return { ...form, becomes: result.becomes };
    case "extraAction": return form;
  }
}

export function stepToForm({ when = ["cast"], part = "", targets, test, results }: UseStep): StepForm {
  const counted = targets.who === "creatures" ? targets : undefined;
  return {
    when, part,
    who: counted ? counted.count ? "creatures" : "area" : targets.who,
    count: String(counted?.count?.base ?? 1),
    growth: String(counted?.count?.perLevel ?? ""),
    repeat: counted?.repeat === true,
    creatureTypes: counted?.creatureTypes ?? [],
    test: !test ? "none" : test.kind === "attack" ? `attack.${test.reach}` : test.kind === "save" ? `save.${test.ability}` : "hp",
    atMost: test?.kind === "hp" ? String(test.atMost) : "",
    results: results.map(resultToForm),
  };
}

function formToResult(form: ResultForm, test: TestChoice): UseResult {
  const on = { on: test === "none" ? "always" as const : form.on, ...(form.condition.trim() && { if: form.condition.trim() }) };
  switch (form.kind) {
    case "damage": return {
      ...on, kind: "damage", damageTypes: form.damageTypes, amount: readAmount(form.amount, form.growth),
      ...(form.half && canHalve(test, { ...form, on: on.on }) && { half: true }),
    };
    case "heal":
    case "tempHp": {
      const word = isWord(form.amount) ? form.amount.trim().toLowerCase() === WHOLE ? "full" as const : "byHand" as const : undefined;
      return { ...on, kind: form.kind, amount: word ?? readAmount(form.amount, form.growth), ...(form.shared && !word && { shared: true }) };
    }
    case "effect": return { ...on, kind: "effect", ...(form.variant && { variant: form.variant }) };
    case "end": return form.own ? { ...on, kind: "end", own: true } : {
      ...on, kind: "end", ...(form.conditions.length > 0 && { conditions: form.conditions }), ...(form.one && form.conditions.length > 1 && { one: true }),
    };
    case "life": return { ...on, kind: "life", becomes: form.becomes };
    case "extraAction": return { ...on, kind: "extraAction" };
  }
}

function formToTest(test: TestChoice, atMost: string): UseTest | null {
  if (test === "none") return null;
  if (test === "hp") return { kind: "hp", atMost: toNumber(atMost) };
  const [kind, value] = test.split(".");
  return (kind === "attack" ? { kind, reach: value } : { kind: "save", ability: value }) as UseTest;
}

/** Only a later step can belong to one part of the effect, or end it. */
export const isLater = (when: readonly Moment[]) => when.length > 0 && !when.includes("cast");
export const canEndOwn = (when: readonly Moment[]) => isLater(when) && !when.includes("ends");

export function formToStep({ when, part, who, count, growth, repeat, creatureTypes, test, atMost, results }: StepForm): UseStep {
  return {
    // The cast alone goes without saying.
    ...(!(when.length === 1 && when[0] === "cast") && { when }),
    ...(part && isLater(when) && { part }),
    targets: who === "self" || who === "affected" ? { who } : {
      who: "creatures",
      count: who === "area" ? null : growing(count, growth),
      ...(who === "creatures" && repeat && { repeat: true }),
      ...(creatureTypes.length > 0 && { creatureTypes }),
    },
    test: formToTest(test, atMost),
    results: results.map(result => formToResult(result.own && !canEndOwn(when) ? { ...result, own: false } : result, test)),
  };
}

// ─── All the rules ────────────────────────────────────────────────────────────

type Checked = { ok: true; rules: EditedRules } | { ok: false; issues: WriteIssue[] };
type Validate = RulesEdit["validate"];

/** The rules, or their problems by path below `at` ("steps.0"); a problem elsewhere keeps its full path. */
function check(rules: EditedRules, at: string, validate: Validate): Checked {
  const result = validate(rules);
  if (result.ok) return { ok: true, rules: result.value };
  return { ok: false, issues: result.issues.map(issue => ({ ...issue, path: issue.path.startsWith(`${at}.`) ? issue.path.slice(at.length + 1) : issue.path })) };
}

/** "Concentration, up to 10 minutes" as an effect's clock. Anything without a length ends by hand. */
export function effectDuration(duration: string): EffectDuration {
  const found = /(\d+) (round|minute|hour|day)/i.exec(duration);
  if (!found) return { kind: "manual" };
  const count = Number(found[1]);
  const clock = { anchor: "source", boundary: "start" } as const;
  const unit = found[2].toLowerCase();
  return unit === "round" ? { kind: "rounds", count, ...clock } : { kind: "minutes", count: count * (unit === "day" ? 1440 : unit === "hour" ? 60 : 1), ...clock };
}

/** The rules with this step at `index`. A step that leaves an effect starts one that lasts as long as the record says. */
export function placeStep(rules: EditedRules, index: number, form: StepForm, { duration, validate }: Pick<RulesEdit, "duration" | "validate">): Checked {
  const step = formToStep(form);
  const effect = rules.effect ?? (step.results.some(({ kind }) => kind === "effect") ? { duration: effectDuration(duration) } : undefined);
  return check({ ...rules, steps: rules.steps.toSpliced(index, 1, step), ...(effect && { effect }) }, `steps.${index}`, validate);
}

/** The rules with this effect. A step that left a part of it that is gone lets the table pick instead. */
export function placeEffect({ steps, ...rules }: EditedRules, effect: EditedEffect, validate: Validate): Checked {
  const keys = effect.variants?.map(({ key }) => key) ?? [];
  return check({
    ...rules,
    steps: steps.map(({ part, ...step }) => ({
      ...step, ...(part !== undefined && keys.includes(part) && { part }),
      results: step.results.map(result => result.kind === "effect" && result.variant !== undefined && !keys.includes(result.variant) ? { on: result.on, ...(result.if !== undefined && { if: result.if }), kind: "effect" } : result),
    })),
    effect,
  }, "effect", validate);
}

/** Without the effect, and without what only makes sense with it. An extra can still reach those of the use it goes with. */
export function removeEffect({ steps, effect: _, ...rules }: EditedRules, extra = false): EditedRules {
  return {
    ...rules,
    steps: steps.filter(({ targets }) => extra || targets.who !== "affected")
      .map(step => ({ ...step, results: step.results.filter(({ kind }) => kind !== "effect") }))
      .filter(({ test, results }) => test !== null || results.length > 0),
  };
}
