import type { EffectTiming } from "../../DTO/effects/types.js";
import type { AddedNumber, Amount, UseResult, UseStep, UseTargets, UseTest, Growing, LaterMoment, Moment, LastingEffect } from "./useRules.js";
import type { SpellEffect } from "./spellCast.js";
import { ABILITY_NAMES, durationLength } from "./effects/words.js";
import { grantTexts } from "./effects/spec.js";

/** The rules of a use in the words of the table, for the Compendium and any form that fills them in. */

export const MOMENT_NAMES: Record<Moment, string> = {
  cast: "On the cast",
  enters: "On entering the area",
  targetTurnStart: "At the start of the target’s turn",
  targetTurnEnd: "At the end of the target’s turn",
  casterTurnStart: "At the start of the caster’s turn",
  casterTurnEnd: "At the end of the caster’s turn",
  action: "With an action",
  bonusAction: "With a Bonus Action",
  reaction: "With a Reaction",
  trigger: "When something sets it off",
  saveFails: "When the save fails again",
  ends: "When it ends",
};

/** A later moment on a button, seen from the creature it happens to. */
export const LATER_NAMES: Record<LaterMoment, string> = {
  enters: "Enters the area",
  targetTurnStart: "Start of its turn",
  targetTurnEnd: "End of its turn",
  casterTurnStart: "Start of the caster’s turn",
  casterTurnEnd: "End of the caster’s turn",
  action: "Action",
  bonusAction: "Bonus Action",
  reaction: "Reaction",
  trigger: "When triggered",
  saveFails: "Fails the save again",
  ends: "After it ended",
};

/** Whoever makes the use, by what owns it. */
export type RulesOwner = "spell" | "feature" | "item" | "creature";
const byOwner = (text: string, owner: RulesOwner = "spell") => owner === "spell" ? text : text.replace("caster", "user").replace("On the cast", "On the use");
export const momentName = (moment: Moment, owner?: RulesOwner) => byOwner(MOMENT_NAMES[moment], owner);
export const laterName = (moment: LaterMoment, owner?: RulesOwner) => byOwner(LATER_NAMES[moment], owner);

/** What each outcome is called, by the test it depends on. */
export const OUTCOME_NAMES: Record<UseTest["kind"], Record<UseResult["on"], string>> = {
  attack: { landed: "on a hit", resisted: "on a miss", always: "hit or miss" },
  save: { landed: "on a failed save", resisted: "on a success", always: "whatever the save" },
  hp: { landed: "at or under the limit", resisted: "above the limit", always: "at any Hit Points" },
};

export const LIFE_NAMES = { stable: "Stable", alive: "Back to life", dead: "Dead" } as const;

const all = new Intl.ListFormat("en", { type: "conjunction" });
const any = new Intl.ListFormat("en", { type: "disjunction" });
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const names = (values: readonly string[]) => values.map(capitalize);

/** What a number grows by: a slot level, or for a cantrip (level 0) the character levels that improve it. */
export const growthNote = (level: number) => level === 0 ? "at levels 5, 11 and 17" : "per slot level";

/** "half Fighter level", "4 × class level", "Wisdom modifier". */
const addedText = ({ of, times = 1 }: AddedNumber, className = "class") => `${times === 0.5 ? "half " : times > 1 ? `${times} × ` : ""}${
  of === "classLevel" ? `${className} level` : of === "proficiency" ? "Proficiency Bonus" : `${ABILITY_NAMES[of]} modifier`}`;

/** Its own dice and number, or with `perLevel` what each level adds: "2d8 + modifier", "1d6". Empty when that is nothing. `className`: of the class that has the feature. */
export function amountText({ dice, flat, modifier, printed, plus = [], atLeast, minimumTotal }: Amount, key: keyof Growing = "base", className?: string): string {
  const own = key === "base";
  return [own && printed && "printed amount", dice?.[key] && [dice.sides, dice.orSides].filter(Boolean).map(sides => `${dice[key]}d${sides}`).join(" or "), flat?.[key], own && modifier && "modifier", ...own ? plus.map(added => addedText(added, className)) : []].filter(Boolean).join(" + ").concat(own && atLeast ? ` (at least ${atLeast})` : own && minimumTotal ? ` (minimum total ${minimumTotal})` : "")
    || (own ? "0" : "");
}

export const testText = (test: UseTest, owner: RulesOwner = "spell"): string => test.kind === "attack" ? `${capitalize(test.reach)} ${owner === "spell" ? "spell " : ""}attack`
  : test.kind === "save" ? `${ABILITY_NAMES[test.ability]} save` : `${test.atMost} Hit Points or fewer`;

const RESULT_NAMES: Record<UseResult["kind"], string> = {
  damage: "damage", heal: "healing", tempHp: "temporary Hit Points", effect: "effect", end: "effect to end", life: "recovery", extraAction: "action",
};
/** A step in a word or two, to tell it from the others of its cast: "Dexterity save", "ranged attack", "healing". */
export const stepName = ({ test, results }: UseStep): string => test?.kind === "attack" ? `${test.reach} attack`
  : test?.kind === "save" ? `${ABILITY_NAMES[test.ability]} save` : test ? "Hit Point check" : results.length ? RESULT_NAMES[results[0].kind] : "Heightened target";

/** Those a step reaches without a count. Later it may be an area or one creature, and the format does not say which. */
export const uncountedText = (when: readonly Moment[] = ["cast"]) => when.includes("cast") || when.includes("enters") ? "Area" : "Each target";

function targetsText(targets: UseTargets, when?: readonly Moment[]): string {
  if (targets.who === "self") return "Self";
  if (targets.who === "affected") return "Those under the effect";
  const { count, repeat, creatureTypes } = targets;
  const kinds = creatureTypes && any.format(names(creatureTypes));
  if (count === null) {
    const place = uncountedText(when);
    return kinds ? `${place}, only ${kinds}` : place;
  }
  const noun = kinds ?? `${repeat ? "target" : "creature"}${count.base === 1 ? "" : "s"}`;
  return `${count.base} ${noun}${repeat ? ", repeats allowed" : ""}`;
}

/** `beside`: the other results in the same phrase. "Leaves" keeps the effect from reading as what they heal or end. */
function leftText(effect: LastingEffect | undefined, key: string | undefined, beside: readonly UseResult[]): string {
  const name = key !== undefined ? effect?.variants?.find(variant => variant.key === key)?.name ?? key
    : effect?.conditions?.length ? all.format(names(effect.conditions.map(condition => condition.name))) : undefined;
  const leaves = beside.some(({ kind }) => name === undefined || ["heal", "tempHp", "end"].includes(kind)) ? "leaves " : "";
  return leaves + (name ?? ((effect?.variants?.length ?? 0) > 1 ? "one of its effects" : "its effect"));
}

/** What a result with a condition would do and when, for whoever answers it: "Prone, if it is Large or smaller". A part named after its condition is told once. */
export const conditionText = (results: readonly UseResult[], effect?: LastingEffect): string => {
  const { condition, told } = conditional(results, effect);
  return told ? `${capitalize(told)}, if ${condition}` : `If ${condition}`;
};
/** The same for what does not come, as nobody said that the condition is met: "Without Paralyzed for Orc: if it isn't an Undead". */
export const unmetText = (results: readonly UseResult[], names: readonly string[], effect?: LastingEffect): string => {
  const { condition, told } = conditional(results, effect);
  return `Without ${told || "this"} for ${all.format(names)}: if ${condition}`;
};
function conditional(results: readonly UseResult[], effect: LastingEffect | undefined) {
  const condition = results[0].if!;
  return { condition, told: all.format(results.map(result => resultText(result, effect, [])).filter(text => !condition.endsWith(text))) };
}

function resultText(result: UseResult, effect: LastingEffect | undefined, beside: readonly UseResult[], className?: string): string {
  switch (result.kind) {
    case "damage": return `${amountText(result.amount, "base", className)} ${any.format(result.damageTypes)}`;
    case "heal":
    case "tempHp": {
      const amount = typeof result.amount === "object" ? amountText(result.amount, "base", className) : result.amount;
      const points = `${result.shared ? "shared " : ""}${result.kind === "heal" ? "" : "temporary "}Hit ${amount === "1" ? "Point" : "Points"}`;
      return `${result.kind === "heal" ? "heals" : "gives"} ${amount === "full" ? `all ${points}` : amount === "byHand" ? `${points} entered by hand` : `${amount} ${points}`}`;
    }
    case "effect": return leftText(effect, result.variant, beside);
    case "end": return result.own ? "ends this effect" : result.conditions ? `ends ${(result.one ? any : all).format(names(result.conditions))}` : "ends an effect";
    case "life": return LIFE_NAMES[result.becomes];
    case "extraAction": return "gives one more action";
  }
}

/** When a result counts, put after it. A hit goes without saying. */
function outcomeText(result: UseResult, test: UseTest | null): string {
  const more = result.if === undefined ? "" : ` if ${result.if}`;
  if (test === null) return more;
  if (result.kind === "damage" && result.half) return `, half ${OUTCOME_NAMES[test.kind].resisted}${more}`;
  return test.kind === "attack" && result.on === "landed" ? more : ` ${OUTCOME_NAMES[test.kind][result.on]}${more}`;
}

function growthTexts({ targets, results }: UseStep, level: number): string[] {
  const note = growthNote(level);
  const rolls = results.flatMap(result => {
    const added = "amount" in result && typeof result.amount === "object" ? amountText(result.amount, "perLevel") : "";
    return added ? [{ added, of: result.kind === "damage" ? any.format(result.damageTypes) : result.kind === "heal" ? "healing" : "temporary Hit Points" }] : [];
  });
  const more = targets.who === "creatures" ? targets.count?.perLevel : undefined;
  return [
    // With several rolls each says which one grows.
    ...rolls.map(({ added, of }) => `+${added}${results.length > 1 ? ` ${of}` : ""} ${note}`),
    ...(more ? [`+${more} ${more === 1 ? "target" : "targets"} ${note}`] : []),
  ];
}

/** One line for one step: "Area · Dexterity save · 8d6 fire, half on a success · +1d6 per slot level". `level` is the spell's own, `className` the class that has the feature. */
export function stepText(step: UseStep, { level, effect, owner, className }: { level: number; effect?: LastingEffect; owner?: RulesOwner; className?: string }): string {
  const { when, part, targets, test, results } = step;
  const under = part !== undefined && (effect?.variants?.find(({ key }) => key === part)?.name ?? part);
  const moments = when?.map(moment => momentName(moment, owner)).map(name => name.charAt(0).toLowerCase() + name.slice(1));
  const outcomes: { on: string; together: UseResult[] }[] = [];
  for (const result of results) {
    const on = outcomeText(result, test);
    if (outcomes.at(-1)?.on === on) outcomes.at(-1)!.together.push(result);
    else outcomes.push({ on, together: [result] });
  }
  return [
    ...(moments ? [capitalize(any.format(moments))] : []),
    targetsText(targets, when) + (under ? ` (${under})` : ""),
    ...(test ? [testText(test, owner)] : []),
    ...outcomes.map(({ on, together }) => all.format(together.map(result => resultText(result, effect, together.filter(other => other !== result), className))) + on),
    ...growthTexts(step, level),
  ].map((part, index) => index === 0 ? part : part.replace(/^(heals|gives|ends|leaves|its|one)\b/, capitalize)).join(" · ");
}

const turnText = ({ anchor, boundary }: EffectTiming, user: string) =>
  `the ${boundary} of ${anchor === "source" ? `the ${user}’s` : anchor === "target" ? "the target’s" : "a combatant’s"} turn`;

/** One line for what the use leaves: "1 minute · Paralyzed · Wisdom save at the end of the target’s turn ends it". */
export function lastingText({ duration, conditions = [], saves = [], variants, bySlot = [], endsWithoutTempHp, losesTempHp, afterwards, ...rules }: LastingEffect & Pick<SpellEffect, "bySlot">, owner?: RulesOwner): string {
  const user = byOwner("caster", owner);
  const changes = bySlot.filter(({ duration: longer, concentration }) => longer || concentration === false);
  const bands = changes.map(({ from, duration: longer, concentration }) =>
    `${[longer && durationLength(longer, user), concentration === false && "no concentration"].filter(Boolean).join(", ")} from slot level ${from}`);
  return [
    durationLength(duration, user),
    ...(conditions.length > 0 ? [all.format(names(conditions.map(({ name }) => name)))] : []),
    ...grantTexts(rules),
    ...saves.map(save => `${ABILITY_NAMES[save.ability]} save at ${turnText(save, user)}${save.onSuccess === "manual" ? "" : " ends it"}`),
    ...(variants ? [any.format(variants.map(({ name }) => name))] : []),
    ...(bands.length > 2 ? [`Longer from slot level ${changes[0].from}`] : bands),
    ...(endsWithoutTempHp ? ["Ends when its temporary Hit Points are used up"] : []),
    ...(losesTempHp ? ["Its temporary Hit Points go when it ends"] : []),
    ...(afterwards ? [`When it ends: ${afterwards}`] : []),
  ].join(" · ");
}
