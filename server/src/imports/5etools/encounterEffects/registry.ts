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
    revision: "08af41aef4366c56e0fa7d65ca3860156a943aabbdbce3acb5140a1481fd4de8",
    candidates: 667, effects: 319, mapped: 687, excluded: 173,
  },
  features: {
    revision: "ad0f23879c0f120a31839cb2ed7f4b830d3134efa5536a22a837ef4dfa589750",
    candidates: 1443, effects: 197, mapped: 427, excluded: 1086,
  },
  items: {
    revision: "118a9b8e723fb83c0d3dd95bd2e464edfba637697115b487a807a8878cb0b10d",
    candidates: 3169, effects: 521, mapped: 2752, excluded: 1955,
  },
  monsters: {
    revision: "e11a8e9784e92d907564250604321caa23b986f19db4d6ea55518ec0a1364beb",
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
