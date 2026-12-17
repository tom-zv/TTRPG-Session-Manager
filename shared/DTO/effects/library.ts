import type { CompendiumGmState } from "../../domain/compendiumScope.js";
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
