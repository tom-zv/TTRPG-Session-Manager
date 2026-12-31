import { effectKey, type EffectOffer, type EffectSuggestion } from "shared/DTO/effects/library.js";
import type { EffectOverrides } from "shared/DTO/effects/types.js";
import { offeredPreset } from "shared/domain/dnd5e/spellEffect.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { Editor, EffectPick } from "./useEffectPicker.js";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Consent to end one concentration was given for another source. */
const asked = (pick: EffectPick): EffectPick => ({ ...pick, concentration: undefined, replaces: undefined });

/** Another source for the same effect. What that source offers for a saved one has to be read first. */
export const withSource = (editor: Editor, source: ApplicationSource): Editor => ({
  ...editor, source,
  pick: editor.pick && { ...asked(editor.pick), ...(editor.pick.installed && { moved: true as const }) },
});

/** The saves of `overrides`, with every DC the person left as the old source had it given back to the new one. */
function savesFor(overrides: EffectOverrides, before: EffectSuggestion | undefined, after: EffectSuggestion | undefined) {
  return overrides.saves?.map((save, index) => {
    const shown = before?.snapshot?.saves[index]?.dc;
    if (save.dc.kind !== "fixed" || shown === undefined || shown === null || save.dc.value !== shown) return save;
    const next = after?.snapshot?.saves[index]?.dc;
    return { ...save, dc: next ? { kind: "fixed" as const, value: next } : { kind: "manual" as const } };
  });
}

/**
 * A saved effect with the source it was moved to: what the person changed stays, and everything they left alone is
 * what the new source has for it. Undefined when that source has no use of it.
 */
export function movedPick(pick: EffectPick, actorScope: string, suggested: EffectSuggestion[], library: EffectOffer[]): EffectPick | undefined {
  const { installed, suggestion: before, usePresetDefaults, variantKey, overrides } = pick;
  if (!installed) return undefined;
  const isPicked = (effect: EffectOffer) => effectKey(effect) === effectKey(installed);
  const suggestion = suggested.find(({ effect }) => isPicked(effect));
  const effect = suggestion?.effect ?? library.find(isPicked);
  if (!effect) return undefined;
  const had = usePresetDefaults ? undefined : before?.choice;
  const has = usePresetDefaults ? undefined : suggestion?.choice;
  const keys = [...new Set([...Object.keys(overrides), ...Object.keys(had?.overrides ?? {})])] as (keyof EffectOverrides)[];
  const changed = Object.fromEntries(keys.filter(key => !same(overrides[key], had?.overrides?.[key])).map(key => [key, overrides[key]])) as EffectOverrides;
  if (changed.saves) changed.saves = savesFor(changed, usePresetDefaults ? undefined : before, suggestion);
  return { ...asked(pick), moved: undefined, actorScope, installed: effect, suggestion,
    variantKey: same(variantKey, had?.variantKey) ? has?.variantKey : variantKey, overrides: { ...has?.overrides, ...changed } };
}

/** The draft once it is known what its new source may use. */
export function settleSource(editor: Editor, actorScope: string, suggested: EffectSuggestion[], library: EffectOffer[]): Editor {
  const { pick } = editor;
  if (!pick?.moved || !pick.installed) return editor;
  const next = movedPick(pick, actorScope, suggested, library);
  if (next) return { ...editor, pick: next };
  const preset = offeredPreset(pick.installed, pick.castLevel);
  const resolved = resolveEffectSnapshot(preset, { variantKey: pick.variantKey ?? undefined, overrides: pick.overrides });
  return { ...editor, pick: undefined, unusable: { name: preset.name, duration: resolved.ok ? resolved.value.duration : pick.overrides.duration } };
}
