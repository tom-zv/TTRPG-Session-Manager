import type { CompendiumCampaignsInput, CompendiumGmState, CompendiumVisibilityInput } from "../../domain/compendiumScope.js";
import type { EffectOverrides, EffectPreset, EffectSnapshot, EffectSource } from "./types.js";

export interface LibraryEffect {
  id: number;
  revision: number;
  preset: EffectPreset;
  /** Read-only destinations in projected sources order. Never part of a preset write. */
  sourceLinks?: readonly ({ kind: EffectSourceKind; id: number } | null)[];
  origin: "personal" | "shared" | "catalog" | "builtIn";
  /** Only the owner sees whether they share it in the current campaign. */
  sharedHere?: boolean;
  gm?: CompendiumGmState & { locallyEdited: boolean };
}

/** Omit unchanged fields. Null removes an optional field from the preset. */
export type EffectPatch = {
  [K in keyof EffectPreset]?: EffectPreset[K] | (K extends "name" ? never : null);
};

export interface EffectChoice {
  pinned?: boolean;
  hidden?: boolean;
  added?: boolean;
  variantKey?: string;
  overrides?: EffectOverrides;
}

/** Private preview for the requesting viewer. Never copy it to encounter state. */
export interface EffectSuggestion {
  effect: LibraryEffect;
  matchedSources: EffectSource[];
  choice?: EffectChoice;
  /** Null if stored defaults no longer fit the current preset. */
  snapshot: EffectSnapshot | null;
}

/** Links authored against this installation. Imported candidates keep their opaque inventory identity. */
export type EffectSourceKind = "spell" | "item" | "option" | "entity";
export const localEffectCandidate = (kind: EffectSourceKind, id: number) => `local:${kind}:${id}`;

/** Create takes an EffectPreset. Delete and reset take only the revision. */
export interface EffectRevision { revision: number }
export interface EffectEditInput extends EffectRevision {
  patch: EffectPatch;
  /** Required for protected fields. Derived from the opened preset, before any edits. */
  sourceProjection?: string;
}

export const isProtectedEffectField = (key: string) =>
  ["sources", "description", "reference", "variants"].includes(key);

// Access can change without advancing the revision. Compare only ordered, visible identities.
export const sourceProjection = (preset: EffectPreset) =>
  JSON.stringify((preset.sources ?? []).map(source => [source.candidateId, source.disambiguator]));

export interface EffectDuplicateInput extends EffectRevision { name?: string }
export interface EffectShareInput extends EffectRevision { shared: boolean }
export type EffectVisibilityInput = EffectRevision & CompendiumVisibilityInput;
export type EffectCampaignsInput = EffectRevision & CompendiumCampaignsInput;
export interface EffectChoiceInput { choice: EffectChoice | null }
