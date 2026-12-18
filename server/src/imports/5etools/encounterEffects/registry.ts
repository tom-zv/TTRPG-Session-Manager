import { buildPack as features } from "./features.js";
import { buildPack as items } from "./items.js";
import { buildPack as monsters } from "./monsters.js";
import { buildPack as spells } from "./spells.js";
import type { BuildPack, Family } from "./packTypes.js";

export const registry: Record<Family, BuildPack> = { spells, features, items, monsters };

// Independent of the builders. Review a changed family with --family before
// promoting its revision here, including any consumers of shared spell rules.
export const reviewed = {
  spells: {
    revision: "494942dd60086b1926e99f25e6475fc98993f1661637c90ad9a202712becbfea",
    candidates: 667, effects: 319, mapped: 673, excluded: 173,
  },
  features: {
    revision: "b488e0dd2cbb3762800e73c85df7b9cfd6804c5a948399d9241a48b0ab0af341",
    candidates: 1443, effects: 191, mapped: 409, excluded: 1101,
  },
  items: {
    revision: "ddc9ff8f597a76067903862d0866cc1481461eb5c42cec9da4d8e2c4266ee774",
    candidates: 3169, effects: 496, mapped: 1871, excluded: 1981,
  },
  monsters: {
    revision: "6a1e2432bc9469ed1df34d5d9dac99d762ce4626f6b380b7e7e0fb0e99a70f6a",
    candidates: 2991, effects: 1226, mapped: 1703, excluded: 2339,
  },
};

export const coreRef = "01b77a4f43acd1de2822250d1046f1a4d83334ec";
export const coreIdDigest = "c91b2f6284081e9ed38e3c3158105dd31e270b88c6a7e888c99b7e4e9646e224";

// Absent from the manifest. If one becomes available it needs its own review.
export const unavailableGroups = [
  "aboleth", "arch-hag", "beholder", "black dragon", "blue dragon", "brass dragon", "bronze dragon",
  "copper dragon", "death tyrant", "demilich", "dracolich", "gold dragon", "green dragon", "kraken",
  "lich", "mummy lord", "red dragon", "shadow dragon", "silver dragon", "sphinx", "unicorn", "vampire",
  "white dragon",
].map(name => `legendaryGroup:${name}|xmm`);
