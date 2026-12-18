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
    revision: "f9ba679d7696c3cebaaa862fcec4b148d6d7d577a3d81e589d8a9a3c99e8387d",
    candidates: 667, effects: 319, mapped: 673, excluded: 173,
  },
  features: {
    revision: "8d64b63ae7b192ded32483b33e98f085e3105eba0595acdf19a5bb375b3a000b",
    candidates: 1443, effects: 191, mapped: 409, excluded: 1101,
  },
  items: {
    revision: "891e5f3a3841468f0b4f062ee120eb1a94f0b0c767b96b7c66a81956e2339ea2",
    candidates: 3169, effects: 496, mapped: 1871, excluded: 1981,
  },
  monsters: {
    revision: "ce59e76c4f34b3b0ea0de6e92ce7a3840935682994ec0a4cfe93fc8476644a51",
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
