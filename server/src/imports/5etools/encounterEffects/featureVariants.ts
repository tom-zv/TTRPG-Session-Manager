import type { EffectDuration, EffectEnding, EffectRules, EffectSave } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";

export interface FeatureMode {
  name: string;
  sources: string[];
  rules: EffectRules;
}

export interface Feature extends FeatureMode {
  variants?: FeatureMode[];
}

/** What one class, or one kind of other option, was decided on. */
export interface Decisions {
  features: Feature[];
  /** `key`: where the same candidate has more than this outcome. */
  exclusions: { reason: string; ids: string[]; key?: string }[];
}

/** Why a candidate has no effect in the library, where more than one file says so. */
export const REASONS = {
  use: "A use of the feature, which has the effect itself.",
  moved: "Forced movement resolves immediately.",
  identity: "Identity or progression only. Apply the acquired option separately.",
  standing: "Standing benefit or action modifier without an independent effect to track.",
  immediate: "Immediate resolution. No separate ongoing effect after the action or roll.",
  casting: "Casting rule or spell access. Use the selected spell for any ongoing effect.",
  resource: "Resource size, recovery or selection. Use the resulting feature outcome.",
  choice: "Choice or resource container. Review the granted options individually.",
} as const;

/** The source dies or is incapacitated. */
export const fallen: EffectEnding[] = ["sourceDead", "sourceIncapacitated"];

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
