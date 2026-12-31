import type { CompendiumCampaignsInput, CompendiumGmState, CompendiumVisibilityInput } from "../../domain/compendiumScope.js";
import type { SpellEffect } from "../../domain/dnd5e/spellCast.js";
import type { EffectOverrides, EffectPreset, EffectRules, EffectSnapshot, EffectSource } from "./types.js";

/** `imported`: as installed. `edited`: installed, then changed by a GM. `homebrew`: made in the app. */
export type EffectOrigin = "imported" | "edited" | "homebrew";

/** Who made a homebrew effect. */
export interface EffectMaker {
  id: number;
  name: string;
  isGm?: true;
}

/** Names what to apply: an effect of the library, or the one a spell leaves. The revision is the record's own. */
export interface EffectRef {
  kind: "library" | "spell";
  id: number;
  revision: number;
}

/** What an effect on the board came from: that, a use of a catalog option or item, or an action of a stat block. A use alone puts the last ones there. */
export type AppliedFrom = EffectRef | { kind: "feature" | "item"; id: number; revision: number; key: string } | { kind: "creature"; id: number; key: string };

/** The kinds number their records apart. */
export const effectKey = ({ kind, id }: Pick<AppliedFrom, "kind" | "id">) => `${kind}:${id}`;

/** The effect of a spell, as the encounter screens offer it. `preset` is at the spell's own level. */
export interface SpellOffer extends EffectRef {
  kind: "spell";
  preset: EffectPreset;
  origin: EffectOrigin;
  /** The book. Two printings of a spell have the same name. */
  source: string;
  level: number;
  bySlot?: SpellEffect["bySlot"];
}

/** Everything that can be applied. */
export type EffectOffer = LibraryEffect | SpellOffer;

export interface LibraryEffect extends EffectRef {
  kind: "library";
  preset: EffectPreset;
  /** Read-only destinations in projected sources order. Never part of a preset write. */
  sourceLinks?: readonly ({ kind: EffectSourceKind; id: number } | null)[];
  origin: EffectOrigin;
  /** Homebrew only. */
  maker?: EffectMaker;
  /** The effect this one was copied from, while the viewer can read that one too. */
  basedOn?: { id: number; name: string };
  /** For a GM in a campaign. `campaign` is absent on an official effect, whose visibility is in `gm`. */
  sharing?: { campaign?: boolean; characterIds: number[] };
  /** A GM's view of an official effect. */
  gm?: CompendiumGmState & { locallyEdited: boolean };
}

/** What the Compendium list filters and searches by. An absent flag is false; without `timed` the duration is manual. */
export interface EffectTracking {
  concentration?: true;
  saves?: true;
  timed?: true;
  /** Condition names. */
  conditions?: string[];
}

/** One line of the Compendium's effect list. The rules, sources and permissions come with the detail read. */
export interface EffectRow extends EffectTracking, Pick<EffectPreset, "name" | "category" | "glyph" | "tint"> {
  id: number;
  origin: EffectOrigin;
  maker?: EffectMaker;
  /** Each variant's tracking with the base rules it keeps. */
  variants?: (EffectTracking & { name: string })[];
}

const trackingOf = ({ concentration, saves, duration, conditions }: EffectRules): EffectTracking => ({
  ...(concentration && { concentration }),
  ...(saves?.length && { saves: true }),
  ...(duration && duration.kind !== "manual" && { timed: true }),
  ...(conditions?.length && { conditions: conditions.map(condition => condition.name) }),
});

/** Reads nothing that depends on which of the effect's sources the viewer may see. */
export function toEffectRow({ id, origin, maker, preset }: Pick<LibraryEffect, "id" | "origin" | "maker" | "preset">): EffectRow {
  const { name, category, glyph, tint, variants } = preset;
  return {
    id, origin, ...(maker && { maker }), name, category, glyph, tint, ...trackingOf(preset),
    ...(variants?.length && {
      variants: variants.map(variant => ({ name: variant.name, ...trackingOf({ ...preset, ...variant.rules }) })),
    }),
  };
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
  effect: EffectOffer;
  /** The library effect's links to what the character has. */
  matchedSources: EffectSource[];
  /** A GM gave it to this character. */
  given?: true;
  /** Only for a library effect. */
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
/** Replaces who a GM shares the effect with in one campaign: its players, or characters of its party. */
export interface EffectShareInput extends EffectRevision {
  /** Homebrew only. An official effect is shown or hidden through its visibility. */
  campaign?: boolean;
  characterIds: number[];
}
export type EffectVisibilityInput = EffectRevision & CompendiumVisibilityInput;
export type EffectCampaignsInput = EffectRevision & CompendiumCampaignsInput;
export interface EffectChoiceInput { choice: EffectChoice | null }
