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
