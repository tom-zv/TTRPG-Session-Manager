import { decisions } from "./spellDecisions.js";
import { childIdentity, sourceIdentity } from "./sourceIdentity.js";
import type { BuildPack, EffectPack, Outcome } from "./packTypes.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";

const keyOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");

// The compiler compares this closed list against the scan, including nested
// choices. Never derive reviews from the records being checked.
export const buildPack: BuildPack = () => {
  const reviews: EffectPack["reviews"] = [];
  const effects: EffectPack["effects"] = [];
  for (const { name, scaling, rules, excluded, modes, skipped, instant } of decisions) {
    const id = sourceIdentity("spell", { name, source: "XPHB" });
    const effectKey = keyOf(name);
    const outcomes: Outcome[] = [];
    reviews.push({ candidateId: id, outcomes });
    const sources: NonNullable<EffectPreset["sources"]> = [];
    const variants: NonNullable<EffectPreset["variants"]> = [];

    function link(candidateId: string, key: string, reason?: string, variantKey?: string) {
      const list = candidateId === id ? outcomes : [];
      if (candidateId !== id) reviews.push({ candidateId, outcomes: list });
      if (reason) {
        list.push({ key, excluded: reason });
        return;
      }
      list.push({ key, effectKey, ...(variantKey && { variantKey }) });
      if (!sources.some(source => source.candidateId === candidateId)) sources.push({ candidateId });
    }

    link(id, "base", excluded);
    if (scaling) {
      const label = scaling === "slot" ? "Using a Higher-Level Spell Slot" : "Cantrip Upgrade";
      link(childIdentity(id, "entriesHigherLevel", label), scaling, excluded);
    }
    for (const [label, reason] of Object.entries(skipped ?? {})) {
      link(childIdentity(id, "entries", label), keyOf(label), reason);
    }
    for (const label of instant ?? []) link(id, keyOf(label), "Resolve immediately without a timer.");
    for (const mode of modes ?? []) {
      const parent = mode.section === "extra" ? childIdentity(id, "entries", "Extra Effect") : id;
      const candidate = mode.section ? childIdentity(parent, "entries", mode.name) : id;
      const key = keyOf(mode.name);
      link(candidate, key, undefined, key);
      variants.push({ key, name: mode.name, rules: mode.rules });
    }
    if (rules) effects.push({ key: effectKey, preset: {
      name, category: "Spell", sources, ...rules, ...(variants.length && { variants }),
    } });
  }
  return { family: "spells", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews, effects };
};
