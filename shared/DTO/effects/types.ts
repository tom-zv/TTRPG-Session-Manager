import type { PcAbility } from "../pcSheets/types.js";
import type { StandardCondition } from "../../domain/dnd5e/effects/conditionRules.js";
import type { StatChange } from "../../domain/dnd5e/statChange.js";

/** What an effect belongs to: a record of this installation, by `localEffectCandidate`. */
export interface EffectSource {
  candidateId: string;
  reference?: string;
}

export type EffectAnchor = "source" | "target" | { instanceId: number };
export type EffectTiming = { anchor: EffectAnchor; boundary: "start" | "end" };
/** When the GM owes a hit from the effect. One rule for the whole effect, without other anchors. */
export type DamageTiming = { anchor: "source" | "target"; boundary: "start" | "end" };
export type EffectDuration =
  | { kind: "manual" }
  /** `current`: a turn that is being played counts already. */
  | (EffectTiming & ({ kind: "nextTurn"; current?: true } | { kind: "rounds" | "minutes"; count: number }));

export type EffectValue =
  | { kind: "fixed"; value: number }
  | { kind: "manual" }
  | { kind: "sourceDC" | "proficiency"; fallback?: number }
  | { kind: "feature"; key: string; fallback?: number };

export interface EffectSave<DC = EffectValue> extends EffectTiming {
  ability: PcAbility;
  dc: DC;
  onSuccess: "endRecipient" | "endApplication" | "manual";
  onFailure: "continue" | "manual";
}

export interface EffectCondition {
  name: StandardCondition;
  dependsOn?: StandardCondition;
}

/** What must happen to the source for the effect to end early, on every target at once. */
export type EffectEnding = "sourceDead" | "sourceIncapacitated" | "sourceConcentrationEnds";

export interface EffectRules<DC = EffectValue> {
  duration?: EffectDuration;
  concentration?: boolean;
  saves?: EffectSave<DC>[];
  conditions?: EffectCondition[];
  changes?: StatChange[];
  /** Gives one more action a turn while it lasts. */
  extraAction?: boolean;
  /** Absent means the effect outlasts its source, apart from concentration. */
  endsWhen?: EffectEnding[];
  reminders?: { context: "apply" | "start" | "end" | "damage" | "active"; text: string }[];
  reference?: string;
}

interface EffectDisplay {
  name: string;
  category?: string;
  glyph?: string;
  tint?: string;
  description?: string;
}

export interface EffectPreset extends EffectDisplay, EffectRules {
  sources?: EffectSource[];
  /** Absent means that nothing reminds the GM of its damage. */
  damageTiming?: DamageTiming;
  variants?: { key: string; name: string; rules: EffectRules }[];
}

/** Omitted fields inherit. Empty lists replace, and null clears the reference. */
export interface EffectOverrides extends Omit<EffectRules, "reference"> {
  reference?: string | null;
  /** For the whole effect only, never for one recipient. Null switches it off. */
  damageTiming?: DamageTiming | null;
  suppress?: StandardCondition[];
}

/** Only authorized, unambiguous values supplied by the caller may be used. */
export interface EffectContext {
  sourceDC?: number;
  proficiency?: number;
  features?: ReadonlyMap<string, number>;
}

export interface EffectSnapshot extends EffectDisplay, EffectRules<number | null> {
  sources: EffectSource[];
  variant?: { key: string; name: string };
  duration: EffectDuration;
  concentration: boolean;
  /** Null DC requires manual entry. No initial save is inferred. */
  saves: EffectSave<number | null>[];
  conditions: EffectCondition[];
  suppress: StandardCondition[];
  /** GM only. No view of a player shows it. */
  damageTiming?: DamageTiming;
  implications: { parent: StandardCondition; child: StandardCondition }[];
}
