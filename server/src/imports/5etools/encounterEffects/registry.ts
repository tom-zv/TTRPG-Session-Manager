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
    revision: "a5bfbd405aeaff8862b412c1cbee3e16b34cf038b112e08323a722e32fe487af",
    candidates: 667, effects: 318, mapped: 687, excluded: 175,
  },
  features: {
    revision: "ad0f23879c0f120a31839cb2ed7f4b830d3134efa5536a22a837ef4dfa589750",
    candidates: 1443, effects: 197, mapped: 427, excluded: 1086,
  },
  items: {
    revision: "8caaef4d1ba9d6e3f3bef4a65890729a8b8fd076dec80dcd1390d500a7352515",
    candidates: 3169, effects: 521, mapped: 2752, excluded: 1955,
  },
  monsters: {
    revision: "046ac15f90bde475f821683790415415bee66de09d341c5bb4d93646557bccb8",
    candidates: 2991, effects: 1231, mapped: 1718, excluded: 2344,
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
