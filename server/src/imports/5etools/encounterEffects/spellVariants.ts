import type { EffectDuration, EffectEnding, EffectRules, EffectSave } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";

export type Mode = { name: string; rules: EffectRules; section?: "entries" | "extra" };
export interface Decision {
  name: string;
  scaling?: "slot" | "cantrip";
  excluded?: string;
  rules?: EffectRules;
  modes?: Mode[];
  skipped?: Record<string, string>;
  instant?: string[];
}

export function minutes(count: number): EffectDuration {
  return { kind: "minutes", count, anchor: "source", boundary: "start" };
}

export function next(anchor: "source" | "target", boundary: "start" | "end"): EffectDuration {
  return { kind: "nextTurn", anchor, boundary };
}

export const manual: EffectDuration = { kind: "manual" };

export function impose(...names: StandardCondition[]): EffectRules {
  return { conditions: names.map(name => ({ name })) };
}

export function repeat(ability: EffectSave["ability"], boundary: EffectSave["boundary"] = "end",
  onSuccess: EffectSave["onSuccess"] = "endRecipient", onFailure: EffectSave["onFailure"] = "continue"): EffectRules {
  return { saves: [{ ability, anchor: "target", boundary, dc: { kind: "sourceDC" }, onSuccess, onFailure }] };
}

export function remind(text: string, context: "active" | "apply" | "start" | "end" | "damage" = "active"): EffectRules {
  return { reminders: [{ context, text }] };
}

/** The victim state of a concentration effect ends when the caster's concentration does. */
export function whileConcentrating(): EffectRules {
  return { endsWhen: ["sourceConcentrationEnds"] };
}

/** A grapple held by a creature ends when it dies or becomes incapacitated (the Grappled condition rule). */
export const grappleEndings: EffectEnding[] = ["sourceDead", "sourceIncapacitated"];

export function releasedWithGrappler(): EffectRules {
  return { endsWhen: [...grappleEndings] };
}

/** Settles a spell's higher-slot dice for a fixed casting level (the spell's own when omitted): adds them to
    the printed base amounts in the same sentence and drops the clause. "each" raises every amount there. */
export function diceAtLevel(text: string, level?: number): string {
  return text.split(/(?<=\.) /).map(sentence => {
    const clause = / \((each )?\+1d(\d+) per slot level above (\d+)\)|, \+1d(\d+) per slot level above (\d+)/.exec(sentence);
    if (!clause) return sentence;
    const [found, each, inner, above = "", outer, trailingAbove] = clause;
    const extra = Math.max((level ?? 0) - Number(above || trailingAbove), 0);
    const die = new RegExp(`(\\d+)d${inner ?? outer}(?!\\d)`, "g");
    const amounts = [...sentence.slice(0, clause.index).matchAll(die)];
    let result = sentence.replace(found, "");
    for (const amount of (each ? amounts : amounts.slice(-1)).reverse()) {
      result = result.slice(0, amount.index) + `${Number(amount[1]) + extra}d${inner ?? outer}`
        + result.slice(amount.index + amount[0].length);
    }
    return result;
  }).join(" ");
}
