import { buildPack as features } from "./features.js";
import { buildPack as monsters } from "./monsters.js";
import type { BuildPack, Family } from "./packTypes.js";

export const registry: Record<Family, BuildPack> = { features, monsters };

// Independent of the builders. Review a changed family with --family before
// promoting its revision here. The monsters also carry what the spells they cast leave.
export const reviewed = {
  features: {
    revision: "da7c04f74fdfb589c209a1bf2ba2d8f48318303d9cb87d0bd36a7f819c0812b8",
    candidates: 1443, effects: 89, mapped: 237, excluded: 1268,
  },
  monsters: {
    revision: "2a86d51296a5fb753804d4bde3073fb7f2b44c69bf3c3d339da6b5697903d31b",
    candidates: 2991, effects: 1231, mapped: 1718, excluded: 2344,
  },
};

export const coreRef = "01b77a4f43acd1de2822250d1046f1a4d83334ec";
export const coreIdDigest = "ca6eb288d8d32305bac44b9afb4e7e77e39a715680539020afc44656da29c083";

// Absent from the manifest. If one becomes available it needs its own review.
export const unavailableGroups = [
  "aboleth", "arch-hag", "beholder", "black dragon", "blue dragon", "brass dragon", "bronze dragon",
  "copper dragon", "death tyrant", "demilich", "dracolich", "gold dragon", "green dragon", "kraken",
  "lich", "mummy lord", "red dragon", "shadow dragon", "silver dragon", "sphinx", "unicorn", "vampire",
  "white dragon",
].map(name => `legendaryGroup:${name}|xmm`);
