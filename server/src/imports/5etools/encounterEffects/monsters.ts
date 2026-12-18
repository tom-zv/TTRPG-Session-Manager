import { monsterDecisions } from "./monsterDecisions.js";
import type { BuildPack, EffectPack, Outcome } from "./packTypes.js";

const slug = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");

export const buildPack: BuildPack = () => {
  const reviews: EffectPack["reviews"] = [];
  const effects: EffectPack["effects"] = [];
  for (const { id: candidateId, label, tracks, excluded } of monsterDecisions) {
    const outcomes: Outcome[] = [];
    const sources = [{ candidateId }];
    if (excluded) outcomes.push({ key: "base", excluded });
    if (tracks) {
      const [base, ...others] = tracks;
      const variants = others.map(({ name, rules }) => ({
        key: slug(name), name, rules: { reference: name, concentration: false, saves: [], conditions: [], ...rules },
      }));
      effects.push({ key: candidateId, preset: { name: label, category: "Monster", sources,
        reference: base.name, ...base.rules, ...(variants.length && { variants }) } });
      outcomes.push({ key: slug(base.name), effectKey: candidateId }, ...variants.map(({ key }) =>
        ({ key, effectKey: candidateId, variantKey: key })));
    }
    reviews.push({ candidateId, outcomes });
  }
  return { family: "monsters", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews, effects };
};
