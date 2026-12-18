import { decisions } from "./spellDecisions.js";
import { minutes, remind } from "./spellVariants.js";
import type { EffectRules } from "shared/DTO/effects/types.js";
import { monsterDecisions } from "./monsterDecisions.js";
import type { BuildPack, EffectPack, Outcome } from "./packTypes.js";

const slug = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");

const spells = new Map(decisions.map(spell => [spell.name.toLowerCase(), spell]));

function fixedSaves(rules: EffectRules, dc?: number): EffectRules {
  if (!dc || !rules.saves) return { ...rules };
  return { ...rules, saves: rules.saves.map(save => save.dc.kind === "sourceDC"
    ? { ...save, dc: { kind: "fixed", value: dc } } : save) };
}

export const buildPack: BuildPack = () => {
  const reviews: EffectPack["reviews"] = [];
  const effects: EffectPack["effects"] = [];
  for (const decision of monsterDecisions) {
    const { id: candidateId, label, tracks, excluded } = decision;
    // The authored label includes the monster and any named parent ability.
    // Keep library keys distinct from the opaque catalog links.
    const abilityKey = slug(label);
    const outcomes: Outcome[] = [];
    const sources = [{ candidateId }];
    if (excluded) outcomes.push({ key: "base", excluded });
    if (tracks) {
      const [base, ...others] = tracks;
      const variants = others.map(({ name, rules }) => ({
        key: slug(name), name, rules: { reference: name, concentration: false, saves: [], conditions: [],
          ...(base.rules.endsWhen && { endsWhen: [] }), ...rules },
      }));
      effects.push({ key: abilityKey, preset: { name: label, category: "Monster", sources,
        ...(decision.save && { description: decision.save }), reference: base.name, ...base.rules,
        ...(variants.length && { variants }) } });
      outcomes.push({ key: slug(base.name), effectKey: abilityKey }, ...variants.map(({ key }) =>
        ({ key, effectKey: abilityKey, variantKey: key })));
    }
    for (const cast of decision.spells ?? []) {
      const spell = spells.get(cast.name);
      if (!spell) throw new Error("Unknown monster spell " + cast.name);
      const key = "cast-" + slug(cast.name);
      if (spell.excluded) {
        outcomes.push({ key, excluded: spell.excluded });
        continue;
      }
      if (!spell.rules) throw new Error("Missing rules for " + cast.name);
      const effectKey = abilityKey + "-" + key;
      const rules = fixedSaves(spell.rules, decision.dc);
      if (cast.day) rules.duration = minutes(1440);
      if (cast.name === "dominate person" && cast.level === 8) rules.duration = minutes(480);
      if (cast.name === "shapechange") rules.concentration = false;
      if (cast.name === "shapechange" || cast.name === "wish" || (cast.name === "charm person" || cast.name === "charm monster") && cast.day) {
        if (!cast.guidance) throw new Error("Missing casting exception for " + label);
        rules.reminders = remind(cast.guidance).reminders;
      }
      const variants = (spell.modes ?? []).filter(mode => !mode.name.startsWith("Slot ")).map(mode =>
        ({ name: mode.name, key: slug(mode.name), rules: fixedSaves(mode.rules, decision.dc) }));
      const description = [decision.dc && "Save DC " + decision.dc, cast.level && "Level " + cast.level,
        cast.guidance].filter(Boolean).join(". ");
      effects.push({ key: effectKey, preset: { name: label + " — " + spell.name, category: "Monster", sources,
        ...rules, ...(description && { description }), ...(variants.length && { variants }) } });
      outcomes.push({ key, effectKey }, ...variants.map(({ key: variantKey }) =>
        ({ key: key + "-" + variantKey, effectKey, variantKey })));
    }
    reviews.push({ candidateId, outcomes });
  }
  return { family: "monsters", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews, effects };
};
