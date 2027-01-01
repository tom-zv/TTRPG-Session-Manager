import type { EffectPreset } from "shared/DTO/effects/types.js";
import { UNFINISHED_CHANGE } from "../changes/ChangesField.js";
import { validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";

const ISSUES: Record<string, string> = {
  name: "Enter a name.",
  duration: "Enter how long it lasts, as a whole number.",
  reminders: "Write each reminder's text, or remove the reminder.",
  changes: UNFINISHED_CHANGE,
  saves: "Give each save a whole-number DC, or another source for it.",
};

/** The first thing wrong with the preset, and whose rules hold it: a variant's key, or "" for the base. */
export function findIssue(preset: EffectPreset): { key: string; field: string; message: string } | null {
  const { variants = [], ...base } = preset;
  const parts = [{ key: "", place: "", rules: base }, ...variants.map(({ key, name, rules }) =>
    ({ key, place: `Variant ${name.trim() || "without a name"}: `, rules: { ...rules, name } }))];
  for (const { key, place, rules } of parts) {
    const result = validateEffectPreset(rules);
    if (!result.ok) {
      const [{ path, message }] = result.issues;
      return { key, field: path, message: place + (ISSUES[path] ?? message) };
    }
  }
  const result = validateEffectPreset(preset);
  return result.ok ? null : { key: "", field: result.issues[0].path, message: result.issues[0].message };
}
