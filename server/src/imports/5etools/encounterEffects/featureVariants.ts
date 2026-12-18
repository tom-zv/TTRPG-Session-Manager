import type { EffectDuration, EffectRules, EffectSave } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";

export interface FeatureMode {
  name: string;
  sources: string[];
  rules: EffectRules;
}

export interface Feature extends FeatureMode {
  variants?: FeatureMode[];
}

export const manual: EffectDuration = { kind: "manual" };
export const start: EffectDuration = { kind: "nextTurn", anchor: "source", boundary: "start" };
export const end: EffectDuration = { kind: "nextTurn", anchor: "source", boundary: "end" };
export const targetStart: EffectDuration = { kind: "nextTurn", anchor: "target", boundary: "start" };
export const targetEnd: EffectDuration = { kind: "nextTurn", anchor: "target", boundary: "end" };

export function minutes(count: number): EffectDuration {
  return { kind: "minutes", count, anchor: "source", boundary: "start" };
}

// Modes replace all inherited rule fields, including any failed-save condition.
export function track(duration: EffectDuration, text: string, conditions: StandardCondition[] = [],
  saves: EffectSave[] = [], concentration = false): EffectRules {
  return { duration, reminders: [{ context: "active", text }], conditions: conditions.map(name => ({ name })),
    saves, concentration };
}

export function repeat(ability: EffectSave["ability"], spellDC = false): EffectSave[] {
  return [{ ability, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue",
    dc: spellDC ? { kind: "sourceDC" } : { kind: "manual" } }];
}
