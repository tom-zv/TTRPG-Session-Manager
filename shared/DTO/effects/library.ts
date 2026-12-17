import type { CompendiumCampaignsInput, CompendiumGmState, CompendiumVisibilityInput } from "../../domain/compendiumScope.js";
import type { EffectOverrides, EffectPreset } from "./types.js";

export interface LibraryEffect {
  id: number;
  revision: number;
  preset: EffectPreset;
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

/** Links authored against this installation. Imported candidates keep their opaque inventory identity. */
export type EffectSourceKind = "spell" | "item" | "option" | "entity";
export const localEffectCandidate = (kind: EffectSourceKind, id: number) => `local:${kind}:${id}`;

/** Create takes an EffectPreset. Delete and reset take only the revision. */
export interface EffectRevision { revision: number }
export interface EffectEditInput extends EffectRevision { patch: EffectPatch }
export interface EffectDuplicateInput extends EffectRevision { name?: string }
export interface EffectShareInput extends EffectRevision { shared: boolean }
export type EffectVisibilityInput = EffectRevision & CompendiumVisibilityInput;
export type EffectCampaignsInput = EffectRevision & CompendiumCampaignsInput;
export interface EffectChoiceInput { choice: EffectChoice | null }
