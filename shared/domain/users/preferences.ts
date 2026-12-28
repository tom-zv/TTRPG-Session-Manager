import type { AiModelChoice, AiModelRef } from "../ai/chat.js";
import { isPlainObject, mergeSettings, resolveSettings, validateSettingsPatch, type ResolvedSettings } from "../encounters/settings.js";
import { ENCOUNTER_SETTINGS, type EncounterSettingsPatch } from "../encounters/dnd5e/settings.js";
import { mergePlayViews, validatePlayViewsPatch, type PlayViews, type PlayViewsPatch } from "./playViews.js";

/** Default encounter settings per game system, applied to newly created encounters. */
const ENCOUNTER_DEFAULT_SCHEMAS = { dnd5e: ENCOUNTER_SETTINGS };

export type EncounterDefaults = { dnd5e?: EncounterSettingsPatch };

const FEEDBACK_SETTINGS = {
  feedback: {
    sound: { type: "boolean", defaultValue: false, label: "Sound", help: "Play combat cues." },
    vibration: { type: "boolean", defaultValue: false, label: "Vibration", help: "Vibrate for combat cues." },
    keepAwake: { type: "boolean", defaultValue: false, label: "Keep awake", help: "Keep the screen awake during combat." },
  },
} as const;

export type CombatFeedback = ResolvedSettings<typeof FEEDBACK_SETTINGS>["feedback"];

/** A stored opt-in is meaningful only when the value is a boolean. */
export const resolveCombatFeedback = (preferences?: unknown): CombatFeedback =>
  resolveSettings(FEEDBACK_SETTINGS, preferences).feedback;

const AI_SETTINGS = {
  ai: {
    enabled: { type: "boolean", defaultValue: false, label: "AI", help: "Use your own AI agents in the app." },
  },
} as const;

/** Off unless switched on. It opens nothing by itself: the AI lock still stands. */
export const resolveAiEnabled = (preferences?: unknown): boolean => resolveSettings(AI_SETTINGS, preferences).ai.enabled;

const aiPreferences = (preferences: unknown): Record<string, unknown> => {
  const ai = isPlainObject(preferences) ? preferences.ai : undefined;
  return isPlainObject(ai) ? ai : {};
};

const MAX_ID = 200;
const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;

export const MAX_AI_FAVORITES = 50;
const MAX_AI_OPTIONS = 20;

/** A choice of model and options as it is stored or sent, or null when it is not one. */
export function readAiChoice(value: unknown): AiModelChoice | null {
  if (!isPlainObject(value) || !isId(value.modelId) || !isPlainObject(value.options)) return null;
  const options = Object.entries(value.options);
  if (options.length > MAX_AI_OPTIONS || !options.every(([key, chosen]) => isId(key) && (typeof chosen === "boolean" || isId(chosen)))) return null;
  return { modelId: value.modelId, options: Object.fromEntries(options) as AiModelChoice["options"] };
}

export function readAiFavorites(value: unknown): AiModelRef[] | null {
  if (!Array.isArray(value) || value.length > MAX_AI_FAVORITES) return null;
  const refs = value.map(entry => (isPlainObject(entry) && isId(entry.providerId) && isId(entry.modelId)
    ? { providerId: entry.providerId, modelId: entry.modelId } : null));
  return refs.every(ref => ref !== null) ? refs : null;
}

export const resolveAiFavorites = (preferences?: unknown): AiModelRef[] => readAiFavorites(aiPreferences(preferences).favorites) ?? [];

/** The provider used last, as stored: it can be one that is not there any more. */
export function resolveAiProvider(preferences: unknown): string | null {
  const { provider } = aiPreferences(preferences);
  return isId(provider) ? provider : null;
}

/** What was chosen last for this provider. */
export function resolveAiChoice(preferences: unknown, providerId: string): AiModelChoice | null {
  const choices = aiPreferences(preferences).choices;
  return isPlainObject(choices) ? readAiChoice(choices[providerId]) : null;
}

export interface UserPreferences {
  [key: string]: unknown;
  encounterDefaults?: EncounterDefaults;
  feedback?: Partial<CombatFeedback>;
  /** GM accounts only. */
  playViews?: PlayViews;
  /**
   * GM accounts only. Favourites, the last choices and the provider used last are written by the AI routes,
   * not by a preferences patch.
   */
  ai?: { enabled?: boolean; favorites?: AiModelRef[]; choices?: Record<string, AiModelChoice>; provider?: string };
}

export type UserPreferencesPatch = Pick<UserPreferences, "encounterDefaults" | "feedback" | "ai"> & { playViews?: PlayViewsPatch };

export function validatePreferencesPatch(value: unknown): UserPreferencesPatch {
  if (!isPlainObject(value)) throw new Error("Preferences must be an object");
  for (const key of Object.keys(value)) {
    if (key === "feedback") validateSettingsPatch(FEEDBACK_SETTINGS, { feedback: value.feedback });
    else if (key === "ai") validateSettingsPatch(AI_SETTINGS, { ai: value.ai });
    else if (key === "playViews") validatePlayViewsPatch(value.playViews);
    else if (key !== "encounterDefaults") throw new Error(`Unsupported preference "${key}"`);
  }
  if (!Object.hasOwn(value, "encounterDefaults")) return value as UserPreferencesPatch;
  if (!isPlainObject(value.encounterDefaults)) throw new Error("encounterDefaults must be an object");
  for (const [system, patch] of Object.entries(value.encounterDefaults)) {
    if (!Object.hasOwn(ENCOUNTER_DEFAULT_SCHEMAS, system)) throw new Error(`Unsupported system "${system}"`);
    validateSettingsPatch(ENCOUNTER_DEFAULT_SCHEMAS[system as keyof typeof ENCOUNTER_DEFAULT_SCHEMAS], patch);
  }
  return value as UserPreferencesPatch;
}

/** Stores only what the user set; defaults are resolved when an encounter is created. */
export function mergeUserPreferences(current: UserPreferences, patch: UserPreferencesPatch): UserPreferences {
  const merged = { ...current };
  if (patch.playViews) merged.playViews = mergePlayViews(current.playViews, patch.playViews);
  if (patch.feedback) merged.feedback = { ...current.feedback, ...patch.feedback };
  if (patch.ai) {
    merged.ai = { ...current.ai, ...patch.ai };
    // Per provider, and each choice whole: an option left out of the new one is cleared.
    if (patch.ai.choices) merged.ai.choices = { ...current.ai?.choices, ...patch.ai.choices };
  }
  if (patch.encounterDefaults) {
    const defaults = { ...current.encounterDefaults };
    if (patch.encounterDefaults.dnd5e) {
      defaults.dnd5e = mergeSettings(defaults.dnd5e ?? {}, patch.encounterDefaults.dnd5e);
    }
    merged.encounterDefaults = defaults;
  }
  return merged;
}
