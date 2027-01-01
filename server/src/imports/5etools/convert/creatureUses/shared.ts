import type { EffectCondition, EffectDuration, EffectEnding, EffectSave } from "shared/DTO/effects/types.js";
import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { Amount, LaterMoment, LastingEffect, LastingRules, UseAbility, UseResult, UseStep } from "shared/domain/dnd5e/useRules.js";
import { grappleEndings, manual, next, remind } from "../effectRules.js";

/** By creature as the import names it, then by section and name of the row: "goblin|xmm", "action/Scimitar". */
export type CreatureUses = Readonly<Record<string, Readonly<Record<string, ActionUse>>>>;

// The steps. A test is only named: its number, and any damage, is what the text prints.
type Results = UseResult[];
const anyone = { who: "creatures", count: null } as const;
export const hit = (...results: Results): UseStep => ({ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "melee" }, results });
export const shot = (...results: Results): UseStep => ({ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "ranged" }, results });
export const save = (ability: UseAbility, ...results: Results): UseStep => ({ targets: anyone, test: { kind: "save", ability }, results });
export const self = (...results: Results): UseStep => ({ targets: { who: "self" }, test: null, results });
/** Whom the GM names: the text asks for no roll, or sets a condition that only the table can judge. */
export const those = (...given: [number, ...Results] | Results): UseStep => {
  const [first, ...rest] = given;
  return typeof first === "number" ? { targets: { who: "creatures", count: { base: first } }, test: null, results: rest as Results }
    : { targets: anyone, test: null, results: given as Results };
};
/** Those the effect is on already. */
export const affected = (...results: Results): UseStep => ({ targets: { who: "affected" }, test: null, results });
export const retried = (ability: UseAbility, ...results: Results): UseStep => ({ targets: { who: "affected" }, test: { kind: "save", ability }, results });
export const later = (when: LaterMoment[], step: UseStep): UseStep => ({ when, ...step });
/** A later step for those under one part of the effect alone. */
export const under = (part: string, step: UseStep): UseStep => ({ ...step, part: keyOf(part) });

// The results. Each names the part of the effect that it leaves. Without a name that is the effect, or the part the GM picks.
const keyOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
const leaves = (on: UseResult["on"]) => (part?: string): UseResult => ({ on, kind: "effect", ...(part !== undefined && { variant: keyOf(part) }) });
export const always = leaves("always");
export const landed = leaves("landed");
export const resisted = leaves("resisted");
/** Results that take more than the outcome. The GM ticks them, once for all that share the condition: "it is Large or smaller". */
export const onlyIf = (condition: string, ...results: Results): Results => results.map(result => ({ ...result, if: condition }));
/**
 * Damage that not every use deals, or that the text has beside words that could change it, so that it cannot be read from there.
 * It takes the place of the same damage where the text prints it. With a condition it comes on top of any other.
 */
export const hurt = (amount: Amount, damageType: string): UseResult => ({ on: "landed", kind: "damage", damageTypes: [damageType], amount });
export const halved = (amount: Amount, damageType: string): UseResult => ({ on: "landed", kind: "damage", damageTypes: [damageType], amount, half: true });
export const stable: UseResult = { on: "landed", kind: "life", becomes: "stable" };
export const dies: UseResult = { on: "always", kind: "life", becomes: "dead" };
export const back = (hp: number): UseResult => ({ on: "always", kind: "heal", amount: { flat: { base: hp } } });
export const gain = (amount: Amount | "byHand"): UseResult => ({ on: "always", kind: "tempHp", amount });
/** `own`: the effect that the later step belongs to, on that creature alone. */
export const ends = (what: StandardCondition[] | "own", on: UseResult["on"] = "always"): UseResult => ({ on, kind: "end", ...(what === "own" ? { own: true } : { conditions: what }) });

/** What a failed repeat of its save makes of the effect. */
export const again = (part: string): UseStep => later(["saveFails"], affected(ends("own"), always(part)));

// The effect.
export const sourceStart = next("source", "start");
export const sourceEnd = next("source", "end");
export const targetStart = next("target", "start");
export const targetEnd = next("target", "end");
/** For what a creature does on the turn of its target: that turn is the one that ends it. */
export const targetTurn = { ...targetEnd, current: true } as const;

/**
 * `text` is read by everybody at the table, so it says only what is true while the effect lasts. What may come after it is
 * said by a later step, by the note of the use or by the words for the end, which only the GM reads.
 *
 * A grapple ends when the grappler dies or is Incapacitated. What lasts "until the grapple ends" is on the same effect.
 */
export const left = (duration: EffectDuration, text?: string, ...names: EffectCondition["name"][]): LastingEffect => ({
  duration, ...(names.length > 0 && { conditions: names.map(name => ({ name })) }), ...(text !== undefined && remind(text)),
  ...(names.includes("grappled") && { endsWhen: [...grappleEndings] }),
});
/** The other conditions go with the first. */
export const dependent = (rules: LastingEffect): LastingEffect =>
  ({ ...rules, conditions: rules.conditions?.map((condition, index, [first]) => index === 0 ? condition : { ...condition, dependsOn: first.name }) });
/** What ends it, in place of what usually would. Nothing: it outlives its source. */
export const until = (rules: LastingEffect, ...endsWhen: EffectEnding[]): LastingEffect => ({ ...rules, endsWhen });
/** The save is repeated at the end of each of the target's turns, against the DC of the action unless it has its own. */
export const retry = (rules: LastingEffect, ability: UseAbility, onFailure: EffectSave["onFailure"] = "continue", dc?: number): LastingEffect => ({
  ...rules, saves: [{ ability, dc: dc === undefined ? { kind: "sourceDC" } : { kind: "fixed", value: dc }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure }],
});
type PartRules = LastingRules & { concentration?: false };
/** A part that lies on somebody else than the creature that concentrates. */
export const apart = (rules: LastingEffect): PartRules => ({ ...rules, concentration: false });

const isEffect = (effect: LastingEffect | Record<string, PartRules>): effect is LastingEffect => "duration" in effect && "kind" in effect.duration!;

/** `effect`: what it leaves, or by name the parts of it, of which a result or the GM picks one. */
export const use = (steps: UseStep[], effect?: LastingEffect | Record<string, PartRules>, note?: string): ActionUse => ({
  steps,
  ...(effect && { effect: isEffect(effect) ? effect : { duration: manual, variants: Object.entries(effect).map(([name, rules]) => ({
    key: keyOf(name), name: name === "Success immunity" ? "Immunity" : name,
    rules: name === "Success immunity" && rules.reminders
      ? { ...rules, reminders: rules.reminders.map(row => ({ ...row, context: "apply" as const })) } : rules,
  })) } }),
  ...(note !== undefined && { note }),
});
/** A creature that comes back after its death: how is the GM's to know, so the effect says nothing of it. */
export const returns = (note: string, duration: EffectDuration = manual): ActionUse =>
  use([self(always()), later(["trigger"], self(ends("own")))], { ...left(duration), afterwards: "It is back with all its HP, unless something prevented that." }, note);
export const concentrate = (action: ActionUse): ActionUse => ({ ...action, concentration: true });
