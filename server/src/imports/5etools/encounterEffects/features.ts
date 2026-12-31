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

  return { family: "features", inputDigest: "aa7a6d48410a58563b506f07d9b540902dd6c53cc2024ce5b0eb409e21d391fa",
    reviews: Array.from(reviews, ([candidateId, outcomes]) => ({ candidateId, outcomes })), effects };
};
