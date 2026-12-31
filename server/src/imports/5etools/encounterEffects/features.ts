import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { BuildPack, Outcome } from "./packTypes.js";
import { decisions } from "./featureDecisions/index.js";

const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");

export const buildPack: BuildPack = () => {
  const reviews = new Map<string, Outcome[]>();
  function review(id: string, outcome: Outcome) {
    const candidateId = "2024|xphb|" + id;
    const outcomes = reviews.get(candidateId) ?? [];
    outcomes.push(outcome);
    reviews.set(candidateId, outcomes);
    return candidateId;
  }

  for (const { reason, ids, key = "base" } of decisions.flatMap(({ exclusions }) => exclusions)) {
    for (const id of ids) review(id, { key, excluded: reason });
  }

  const effects = decisions.flatMap(({ features }) => features).map(feature => {
    const effectKey = keyOf(feature.name);
    const links = new Set<string>();
    function mapSources(ids: string[], variantKey?: string) {
      for (const id of ids) {
        links.add(review(id, variantKey ? { key: effectKey + "/" + variantKey, effectKey, variantKey }
          : { key: effectKey, effectKey }));
      }
    }

    mapSources(feature.sources);
    const variants = feature.variants?.map(({ name, rules, sources }) => {
      const key = keyOf(name);
      mapSources(sources, key);
      return { key, name, rules };
    });
    const preset: EffectPreset = {
      name: feature.name, category: "Feature", ...feature.rules,
      sources: Array.from(links, candidateId => ({ candidateId })),
      ...(variants && { variants }),
    };
    return { key: effectKey, preset };
  });

  return { family: "features", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews: Array.from(reviews, ([candidateId, outcomes]) => ({ candidateId, outcomes })), effects };
};
