import { buildPack as features } from "./features.js";
import { buildPack as items } from "./items.js";
import { buildPack as monsters } from "./monsters.js";
import type { BuildPack, Family } from "./packTypes.js";

export const registry: Record<Family, BuildPack> = { features, items, monsters };

// Independent of the builders. Review a changed family with --family before
// promoting its revision here. The items and monsters also carry what the spells they cast leave.
export const reviewed = {
  features: {
    revision: "fb71e16ccee7f564c1844623d628f4fb9fa3f2117108e094bf76e9537b15505e",
    candidates: 1443, effects: 175, mapped: 384, excluded: 1127,
  },
  items: {
    revision: "09b26473ba657ec727861c282c42d34937e557ab6ab9573ad1b2090e7d2dcc86",
    candidates: 3169, effects: 521, mapped: 2750, excluded: 1955,
  },
  monsters: {
    revision: "f91e2c751c7488f9a6d282e8025ecd7d6aec911f1ed602586ca24859b654dffb",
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
