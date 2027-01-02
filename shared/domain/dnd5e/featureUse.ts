import type { PcCastTerms, PcCatalogBranch, PcSlotPrice } from "../../DTO/pcCatalog/types.js";
import type { PcTiming } from "../../DTO/pcSheets/types.js";
import { at, list, object, oneOf, optional, when, whole, type Check } from "../shapeChecks.js";
import type { WriteValidation } from "../writeValidation.js";
import { SPELL_SCHOOLS, type SpellSchool } from "./spell.js";
import { ADDED_NUMBERS, rulesFormat, type AddedNumber, type Amount, type LastingEffect, type UseRules } from "./useRules.js";

/**
 * One thing a class, species or other feature lets its holder do: `uses` of a catalog option. It says what happens in the
 * format every use has, and beside it what it costs. A feature that lets somebody cast a spell grants that spell instead, unless
 * the spell is anyone's choice from a whole list (`casts`).
 */
export interface FeatureUse extends UseRules {
  /** Names the use within its option. */
  key: string;
  name: string;
  /** Only available while this answer is selected on the feature. */
  branch?: PcCatalogBranch;
  /** The catalog name of another option held in the same class. */
  requiresFeature?: string;
  /** Where only one printing of that feature qualifies. */
  requiresBook?: string;
  /** This form starts only as part of the named cast, which also pays for it. */
  onCast?: "huntersMark" | CastOption;
  timing?: Exclude<PcTiming, "other">;
  /** Absent: it costs nothing. An extra never does: the use it goes with pays. */
  cost?: UseCost;
  /** A spell slot that it takes: beside `cost`, or with `either` in place of it once the counter cannot pay, never before. Never for an extra or a cast. */
  slot?: PcSlotPrice & { either?: true };
  /** Once per turn, whoever's turn it is. */
  limit?: "turn";
  /** What the turn allows once, where several uses share it. Absent: the use itself. */
  limitName?: string;
  /** The key of another use of the same class that this one is a better version of. Whoever holds both is offered this one. */
  replaces?: string;
  /** The key of another use of the same class that this one is an extra of: chosen in its form and applied after it. */
  with?: string;
  /** An extra that the rules give with every such use: it starts chosen. */
  always?: true;
  /** Its effect is held by concentration. */
  concentration?: true;
  /** The concentration its user holds ends, and nothing takes its place. */
  endsConcentration?: true;
  /** Its user has one of these at a time: the effect of the next use with this name ends the one before, on everybody. */
  single?: string;
  effect?: FeatureEffect;
  /** A spell chosen as it is made, which then says everything that happens. */
  casts?: CastFromList;
}

/** An option of a spell, chosen and paid for when casting it. */
export interface CastOption {
  spells?: string[];
  school?: SpellSchool;
  /** Paid with a spell slot (Spellcasting or Pact Magic). */
  slot?: true;
  /** Spell level must be at least this (1 excludes cantrips). */
  minLevel?: number;
  /** The spell makes no attack roll and forces no saving throw. */
  noAttackOrSave?: true;
  /** The spell rolls damage dice. */
  rollsDamage?: true;
  /** The spell makes a spell attack roll. */
  spellAttack?: true;
  /** The spell's range is not Self. */
  notSelf?: true;
  group?: "metamagic";
  change?: "twin" | "level" | "extend" | "transmute" | "secondTarget" | "heightened" | "careful" | "sculpt";
  beside?: true;
  takes?: "bonus action";
  /** The spell lasts a minute and needs no Concentration. */
  brief?: "minute";
  /** What the effect of the spell also says. */
  adds?: string;
}

/** Any spell on the list of the class that holds the feature, prepared or not, at its own level. What the cast takes is the timing of the use. */
export interface CastFromList {
  upTo: number;
  /** Not one that is cast as a Reaction. */
  noReaction?: true;
  /** Spells of any list and level beside those, by name. */
  also?: string[];
  terms?: Omit<PcCastTerms, "takes">;
}

/** Why a use cannot cast this spell. `listed`: whether it is on the list of the class. Asked by the list that is offered, the form and the server. */
export function castIssue({ upTo, noReaction, also = [] }: CastFromList, spell: { name: string; level: number; castingUnit: string }, listed: boolean): string | undefined {
  if (!also.some(name => name.toLowerCase() === spell.name.toLowerCase())) {
    if (!listed) return `${spell.name} is not on the spell list of this class.`;
    if (spell.level > upTo) return `${spell.name} is a level ${spell.level} spell. The limit is level ${upTo}.`;
  }
  return noReaction && spell.castingUnit === "reaction" ? `${spell.name} is cast as a Reaction, which this cannot do.` : undefined;
}

/** Taken from the feature's own counter of this `resourceKey`: a fixed amount, or so much for each Hit Point it restores and each condition it ends. */
export type UseCost = { pool: string } & ({ amount: number; per?: never } | { amount?: never; per: { hp?: number; condition?: number; level?: number } });

export interface FeatureEffect extends LastingEffect {
  /** The number on the feature's card stands beside the effect's name, as it was at the use: "Bardic Inspiration d8". */
  shows?: "printed";
}

export const FEATURE_USE_LIMITS = { uses: 20, key: 64, name: 80, amount: 99, times: 20, note: 400 } as const;

const times: Check = (value, path) => when(value === 0.5 || whole(2, FEATURE_USE_LIMITS.times)(value, path).length === 0, path, `Expected a half, or a whole number from 2 to ${FEATURE_USE_LIMITS.times}.`);
const plus: Check = (value, path) => {
  const issues = list(object({ of: oneOf(...ADDED_NUMBERS), times: optional(times) }), 1)(value, path);
  if (issues.length > 0) return issues;
  const named = (value as AddedNumber[]).map(({ of }) => of);
  return named.flatMap((of, index) => when(named.indexOf(of) === index, at(path, index), "Name each number once."));
};

const { fields, fit, fitExtra } = rulesFormat({ growing: { perLevel: optional(whole(1, FEATURE_USE_LIMITS.amount)), most: optional(whole(1, FEATURE_USE_LIMITS.amount)) }, amount: { printed: optional(oneOf(true)), plus: optional(plus), atLeast: optional(oneOf(1)), minimumTotal: optional(oneOf(1)) }, effect: { shows: optional(oneOf("printed")) }, variantRules: {} });

export const useKey: Check = (value, path) => when(typeof value === "string" && value.length <= FEATURE_USE_LIMITS.key && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value), path, "Expected a key of lower-case words joined by hyphens.");
export const useText = (max: number): Check => (value, path) => when(typeof value === "string" && value !== "" && value.length <= max && value === value.trim(), path, `Expected a trimmed text of 1 to ${max} characters.`);

/** The card's dice stand in place of others, and only a number of the holder is added to them. Only such a number can be too low. */
const amountsFit: Check = (value, path) => (value as unknown as FeatureUse).steps.flatMap(({ results }, step) => results.flatMap((result, place) => {
  if (!("amount" in result) || typeof result.amount !== "object") return [];
  const { printed, dice, flat, plus: added, atLeast, minimumTotal } = result.amount, here = at(at(at(at(at(path, "steps"), step), "results"), place), "amount");
  return [...when(!printed || dice === undefined && flat === undefined, here, "The printed amount takes the place of others."),
    ...when(minimumTotal === undefined || (dice !== undefined || printed === true) && atLeast === undefined, at(here, "minimumTotal"), "A rolled total can have one minimum."),
    ...when(atLeast === undefined || added !== undefined, at(here, "atLeast"), "Only what a number of its holder is added to has a minimum.")];
}));

const price = whole(1, FEATURE_USE_LIMITS.amount);
const cost = object({ pool: useText(FEATURE_USE_LIMITS.key), amount: optional(price), per: optional(object({ hp: optional(price), condition: optional(price), level: optional(price) })) },
  (value, path) => when((value.amount === undefined) !== (value.per === undefined), path, "Expected one price: an amount, or so much for each thing.")
    .concat(when(value.per === undefined || Object.keys(value.per as object).length > 0, at(path, "per"), "Say what it costs for each.")));
const slot = object({ kind: oneOf("pact", "slot"), level: optional(whole(1, 9)), exact: optional(oneOf(true)), either: optional(oneOf(true)) },
  (value, path) => when(value.kind === "slot" ? value.level !== undefined : value.level === undefined && value.exact === undefined, path, "A slot has a level. One of Pact Magic is named by that alone."));
/** A slot is one for the whole use, whatever the use does. */
const slotFits: Check = (value, path) => {
  const use = value as unknown as FeatureUse, { slot: paid, cost: counter } = use, here = at(path, "slot");
  return !paid ? [] : [
    ...when(!paid.either || !!counter, at(here, "either"), "Without a counter there is nothing to choose between."),
    ...when(!counter?.per, here, "A slot goes with a fixed price."),
    ...(["with", "casts", "onCast"] as const).flatMap(field => when(use[field] === undefined, at(path, field), "This takes no slot of its own.")),
  ];
};

/** Only a use that is paid with a slot has a slot level to grow with, and a number of targets never does. */
const grows: Check = (value, path) => {
  const { steps, slot: paid } = value as unknown as FeatureUse;
  return steps.flatMap(({ targets, results }, step) => {
    const here = at(at(path, "steps"), step);
    return [...when(targets.who !== "creatures" || !targets.count || targets.count.perLevel === undefined && targets.count.most === undefined, at(at(here, "targets"), "count"), "The number of targets does not grow."),
      ...results.flatMap((result, place) => {
        if (!("amount" in result) || typeof result.amount !== "object") return [];
        return (["dice", "flat"] as const).flatMap(part => {
          const row = (result.amount as Amount)[part], where = at(at(at(at(at(here, "results"), place), "amount"), part), "perLevel");
          return [...when(!!paid && !paid.either || row?.perLevel === undefined, where, "Only what a slot always pays for grows with its level."),
            ...when(row?.most === undefined || row.perLevel !== undefined, where, "Only what grows has a most.")];
        });
      })];
  });
};

/** What is done as the use is made, and so what its price can follow from. */
export const resultsAtOnce = ({ steps }: Pick<FeatureUse, "steps">) => steps.flatMap(({ when: moments, results }) => moments && !moments.includes("cast") ? [] : results);

/** A price by content needs that content in what is done at once, as something the table enters. */
const pricedContent: Check = (value, path) => {
  const { cost: paid, steps } = value as unknown as FeatureUse, results = resultsAtOnce({ steps }), here = at(at(path, "cost"), "per");
  return [
    ...when(!paid?.per?.level || typeof (value as FeatureUse).onCast === "object", at(here, "level"), "Only a cast has a spell level."),
    ...when(!paid?.per?.hp || results.some(result => result.kind === "heal" && result.amount !== "full"), at(here, "hp"), "It heals no amount that could be paid for."),
    ...when(!paid?.per?.condition || results.some(result => result.kind === "end" && result.conditions), at(here, "condition"), "It ends no named condition that could be paid for."),
  ];
};

/** An extra has no price, no turn, no later moment and no end of its own: all that is the main use's. */
const extraAlone: Check = (value, path) => {
  const { steps, effect, ...extra } = value as unknown as FeatureUse;
  return [
    ...(["timing", "cost", "limit", "concentration", "endsConcentration", "single"] as const).flatMap(field => when(extra[field] === undefined, at(path, field), "This is said by the use it goes with.")),
    ...steps.flatMap((step, index) => when(step.when === undefined, at(at(at(path, "steps"), index), "when"), "An extra happens with the use it goes with.")),
    ...(["afterwards", "endsWithoutTempHp", "losesTempHp"] as const).flatMap(field => when(effect?.[field] === undefined, at(at(path, "effect"), field), "This is said by the use it goes with.")),
  ];
};

const casts = object({ upTo: whole(0, 9), noReaction: optional(oneOf(true)), also: optional(list(useText(FEATURE_USE_LIMITS.name), 1, FEATURE_USE_LIMITS.uses)),
  terms: optional(object({ brief: optional(oneOf(true)), noMaterials: optional(oneOf(true)), note: optional(useText(FEATURE_USE_LIMITS.note)) })) });
/** The spell has the steps, the effect and the concentration. */
const castAlone: Check = (value, path) => {
  const { steps, ...own } = value as unknown as FeatureUse;
  return [...when(!steps.length, at(path, "steps"), "The spell says what happens."),
    ...when(!own.cost || own.cost.amount === 1, at(path, "cost"), "A cast takes one use."),
    ...(["with", "effect", "concentration", "endsConcentration", "onCast"] as const).flatMap(field => when(own[field] === undefined, at(path, field), "The spell says this."))];
};

const castOption = object({
  spells: optional(list(useText(FEATURE_USE_LIMITS.name), 1)),
  school: optional(oneOf(...SPELL_SCHOOLS)),
  slot: optional(oneOf(true)),
  minLevel: optional(whole(1, 9)),
  noAttackOrSave: optional(oneOf(true)),
  rollsDamage: optional(oneOf(true)),
  spellAttack: optional(oneOf(true)),
  notSelf: optional(oneOf(true)),
  group: optional(oneOf("metamagic")),
  change: optional(oneOf("twin", "level", "extend", "transmute", "secondTarget", "heightened", "careful", "sculpt")),
  beside: optional(oneOf(true)), takes: optional(oneOf("bonus action")),
  brief: optional(oneOf("minute")), adds: optional(useText(FEATURE_USE_LIMITS.note)),
});
const onCast: Check = (value, path) => value === "huntersMark" ? [] : castOption(value, path);

const use = object({
  key: useKey, name: useText(FEATURE_USE_LIMITS.name), timing: optional(oneOf("action", "bonus action", "reaction")),
  requiresFeature: optional(useText(FEATURE_USE_LIMITS.name)), requiresBook: optional(useText(FEATURE_USE_LIMITS.name)),
  onCast: optional(onCast), branch: optional(object({ groupId: useKey, alternativeId: useKey })),
  cost: optional(cost), slot: optional(slot), limit: optional(oneOf("turn")), limitName: optional(useText(FEATURE_USE_LIMITS.name)), replaces: optional(useKey), with: optional(useKey), always: optional(oneOf(true)),
  concentration: optional(oneOf(true)), endsConcentration: optional(oneOf(true)), single: optional(useKey), casts: optional(casts), ...fields,
}, (value, path) => [...(value.with === undefined ? fit : fitExtra)(value, path), ...amountsFit(value, path), ...slotFits(value, path), ...grows(value, path), ...pricedContent(value, path),
  ...typeof value.onCast !== "object" ? [] : [
    ...when(!(value.steps as UseRules["steps"]).length, at(path, "steps"), "The spell says what happens."),
    ...["timing", "with", "effect", "concentration", "endsConcentration"].flatMap(field => when(value[field] === undefined, at(path, field), "The cast says this.")),
  ],
  ...when(value.single === undefined || value.effect !== undefined, at(path, "single"), "Without an effect there is none to end."),
  ...when(value.single === undefined || value.onCast === undefined, at(path, "single"), "The cast says this."),
  ...when(value.always === undefined || value.with !== undefined, at(path, "always"), "Only what goes with another use comes with it."),
  ...when(!value.requiresBook || !!value.requiresFeature, at(path, "requiresBook"), "Name the required feature too."),
  ...value.with === undefined ? [] : extraAlone(value, path), ...value.casts === undefined ? [] : castAlone(value, path),
  ...(["replaces", "with"] as const).flatMap(field => when(value[field] !== value.key, at(path, field), "Name another use."))]);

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

/** "a Pact Magic slot", "a level 3+ spell slot" */
export const slotText = (price: PcSlotPrice) => price.kind === "pact" ? "a Pact Magic slot" : price.level === 1 && !price.exact ? "a spell slot" : `a level ${price.level}${price.exact ? "" : "+"} spell slot`;

/** What a use costs, how often it can be made and which other it belongs to, in a few words. */
export function termsOfUse({ onCast: choice, cost, slot, limit, concentration, single, with: main, always, replaces, requiresFeature, requiresBook, casts: cast }: FeatureUse): string[] {
  const words = (key: string) => key.replaceAll("-", " ");
  const each = [cost?.per?.level && `${cost.per.level} per spell level (at least one)`, cost?.per?.hp && `${cost.per.hp} for each Hit Point`, cost?.per?.condition && `${cost.per.condition} for each condition`].filter(Boolean).join(", ");
  return [...typeof choice === "object" ? [`When casting ${choice.spells?.join(" or ") ?? "a spell"}`] : [], ...cost || slot ? [[cost && `${each || cost.amount} of ${words(cost.pool)}`, slot && slotText(slot)].filter(Boolean).join(slot?.either ? " or " : " and ")] : [], ...limit ? ["once per turn"] : [], ...concentration ? ["Concentration"] : [], ...single === undefined ? [] : ["one at a time"],
    ...cast ? [`casts a spell of its class up to level ${cast.upTo}${cast.noReaction ? ", no Reaction" : ""}${cast.also ? `, or ${cast.also.join(", ")}` : ""}`] : [],
    ...requiresFeature ? [`requires ${requiresFeature}${requiresBook ? ` (${requiresBook})` : ""}`] : [],
    ...main === undefined ? [] : [`${always ? "always " : ""}goes with ${words(main)}`], ...replaces === undefined ? [] : [`replaces ${words(replaces)}`]];
}

const amountsOf = ({ steps }: Pick<UseRules, "steps">): Amount[] =>
  steps.flatMap(({ results }) => results.flatMap(result => "amount" in result && typeof result.amount === "object" ? [result.amount] : []));

/** Whether an amount follows the level of the class that the feature is held by. */
export const needsClassLevel = (use: Pick<UseRules, "steps">) => amountsOf(use).some(({ plus: added }) => added?.some(({ of }) => of === "classLevel"));

/** Whether a use rests on a number of its card: one to roll or to show, or the DC or bonus of its tests. */
export function printedNeeds({ steps, effect }: UseRules & { effect?: FeatureEffect }): { dice: boolean; dc: boolean; attack: boolean } {
  const tests = steps.flatMap(step => step.test ?? []);
  return {
    dice: effect?.shows === "printed" || amountsOf({ steps }).some(({ printed }) => printed),
    dc: tests.some(({ kind }) => kind === "save") || [effect, ...effect?.variants?.map(row => row.rules) ?? []].some(rules => rules?.saves?.some(save => save.dc.kind === "sourceDC")),
    attack: tests.some(({ kind }) => kind === "attack"),
  };
}
