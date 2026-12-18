import { itemDecisions, type ItemDecision } from "./itemDecisions.js";
import { childIdentity, sourceIdentity } from "./sourceIdentity.js";
import { decisions } from "./spellDecisions.js";
import type { BuildPack, EffectPack, Outcome } from "./packTypes.js";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";

const spells = new Map(decisions.map(spell => [spell.name.toLowerCase(), spell]));
const keyOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");
const bases = new Map(itemDecisions.filter(row => row.origin === "baseitem").map(row =>
  [row.name.toLowerCase(), sourceIdentity("baseitem", { name: row.name, source: row.source ?? "XDMG" })]));

function identities({ name, origin = "item", source = "XDMG", bases: selected }: ItemDecision) {
  const family = sourceIdentity(origin, { name, abbreviation: name, source });
  return [family, ...(selected ?? []).map(base => {
    const id = bases.get(base);
    if (!id) throw new Error("Unknown reviewed base " + base);
    return childIdentity(family, "specific", id);
  })];
}

function sectionId(parent: string, path: string) {
  return path.split("/").reduce((id, label) => childIdentity(id, "entries", label), parent);
}

// A spell cast from an item can have a fixed save DC. Apply it to repeat
// saves in alternate modes too. Item-only effects have separate authored rules.
function cast(rules: EffectRules, item: ItemDecision): EffectRules {
  const dc = item.dc;
  return {
    ...rules,
    ...(dc && rules.saves && { saves: rules.saves.map(save => save.dc.kind === "sourceDC"
      ? { ...save, dc: { kind: "fixed" as const, value: dc } } : save) }),
    ...(item.noConcentration && { concentration: false }),
  };
}

export const buildPack: BuildPack = () => {
  const reviews: EffectPack["reviews"] = [];
  const effects: EffectPack["effects"] = [];
  for (const item of itemDecisions) {
    const ids = identities(item);
    const key = keyOf(item.name);
    const outcomes = new Map<string, Outcome[]>();
    const presets = new Map<string, EffectPreset>();
    if (item.excluded) outcomes.set("base", [{ key: "base", excluded: item.excluded }]);

    if (item.tracks) {
      const [base, ...alternatives] = item.tracks;
      const variants = alternatives.map(({ name, rules }) => ({
        key: keyOf(name), name,
        // An item mode is a complete alternative. Never inherit a previous
        // recipient's save, impairment or concentration into a new result.
        rules: { reference: name, concentration: false, saves: [], conditions: [], ...rules },
      }));
      presets.set(key, { name: item.name, category: "Item", ...base.rules,
        reference: base.name, ...(variants.length && { variants }) });
      for (const { name } of item.tracks) {
        const mode = keyOf(name);
        outcomes.set(name, [{ key: mode, effectKey: key, ...(name !== base.name && { variantKey: mode }) }]);
      }
    }

    for (const label of item.spells ?? []) {
      const spell = spells.get(label);
      if (!spell) throw new Error("Unknown XPHB spell " + label);
      const spellKey = "cast-" + keyOf(label);
      if (spell.excluded) {
        outcomes.set(label, [{ key: spellKey, excluded: spell.excluded }]);
        continue;
      }
      if (!spell.rules) throw new Error("Missing spell rules for " + label);
      const effectKey = key + "-" + spellKey;
      // These items cast at a prescribed level. Upcast options from the
      // general spell are unavailable, as are any explicitly restricted modes.
      const allowed = item.spellModes?.[label];
      const variants = (spell.modes ?? [])
        .filter(mode => allowed ? allowed.includes(mode.name) : !mode.name.startsWith("Slot "))
        .map(({ name, rules }) => ({ name, key: keyOf(name), rules: cast(rules, item) }));
      const description = [item.guidance, item.dc && "Save DC " + item.dc].filter(Boolean).join(" ");
      presets.set(effectKey, { name: item.name + " — " + spell.name, category: "Item",
        ...cast(spell.rules, item), ...(description && { description }), ...(variants.length && { variants }) });
      outcomes.set(label, [{ key: spellKey, effectKey }, ...variants.map(({ key: variantKey }) =>
        ({ key: spellKey + "-" + variantKey, effectKey, variantKey }))]);
    }

    function review(candidateId: string, labels: string[]) {
      const selected = labels.flatMap(label => {
        const result = outcomes.get(label);
        if (!result) throw new Error("Unknown outcome " + candidateId + " / " + label);
        return result;
      });
      reviews.push({ candidateId, outcomes: selected });
      for (const result of selected) {
        if ("excluded" in result) continue;
        const preset = presets.get(result.effectKey)!;
        const sources = preset.sources ??= [];
        if (!sources.some(source => source.candidateId === candidateId)) sources.push({ candidateId });
      }
    }

    for (const id of ids) {
      review(id, [...outcomes.keys()]);
      for (const [path, labels] of Object.entries(item.sections ?? {})) review(sectionId(id, path), labels);
      for (const path of item.skipped ?? []) {
        reviews.push({ candidateId: sectionId(id, path), outcomes: [{ key: "base",
          excluded: item.excluded ?? "Passive, immediate, descriptive or recharge clause with no separate encounter effect." }] });
      }
    }
    for (const [effectKey, preset] of presets) effects.push({ key: effectKey, preset });
  }
  return { family: "items", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews, effects };
};
