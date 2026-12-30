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
    revision: "af123a1266af672459c6afb0b44bfeeb24ba39058846cd206838c16bfbc4c06c",
    candidates: 667, effects: 319, mapped: 674, excluded: 173,
  },
  features: {
    revision: "ad0f23879c0f120a31839cb2ed7f4b830d3134efa5536a22a837ef4dfa589750",
    candidates: 1443, effects: 197, mapped: 427, excluded: 1086,
  },
  items: {
    revision: "c83c40bd6067ba93e33be021b10686f64ecf855b0b86d8872195935af55b3fe3",
    candidates: 3169, effects: 521, mapped: 2752, excluded: 1955,
  },
  monsters: {
    revision: "28b68dbcf721d7c60290c73756a210c4bb9d7e2cc78948d07c7f70dfef51443d",
    candidates: 2991, effects: 1231, mapped: 1712, excluded: 2344,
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
