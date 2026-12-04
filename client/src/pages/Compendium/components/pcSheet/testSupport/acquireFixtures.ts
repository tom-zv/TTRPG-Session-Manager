// The design's Runeguard journey (design.md §2): a homebrew d12 half caster with Rune Charges equal to
// twice its level and a feature at levels 1, 3 and 4, plus a character who holds it at level 3.
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogSpellcasting } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcSheet, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { emptyCaster, reprojectSheet } from "./fixtures.js";

const identity = ({ id, kind, name, source, origin, level }: PcCatalogOptionDetail): PcCatalogOptionIdentity =>
  ({ id, kind, name, source, origin, ...(level !== undefined ? { level } : {}) });

export const RUNE_IDS = {
  runeguard: 201, stonebound: 202, runeSight: 211, runeWard: 213, runicSurge: 214,
  classId: "runeguard" as PcClassId,
  poolId: "pool-rune-charges" as PcManualPoolId,
  sourceId: "runeguard-spells" as PcSpellSourceId,
  sightFeature: "feature-rune-sight" as PcFeatureId,
  wardFeature: "feature-rune-ward" as PcFeatureId,
} as const;

const feature = (id: number, name: string, level: number): PcCatalogOptionDetail => ({
  id, kind: "classFeature", name, source: "IRONVALE", origin: "homebrew", level, revision: 1,
  sections: [{ text: `${name}: a Runeguard feature.` }], metadata: {}, choices: [], references: [],
});

export const runeSight = feature(RUNE_IDS.runeSight, "Rune Sight", 1);
export const runeWard = feature(RUNE_IDS.runeWard, "Rune Ward", 3);
export const runicSurge = feature(RUNE_IDS.runicSurge, "Runic Surge", 4);

export const RUNEGUARD_CASTING: PcCatalogSpellcasting = { ability: "wis", progression: "half", preparation: "prepared" };

export const runeguard: PcCatalogOptionDetail = {
  id: RUNE_IDS.runeguard, kind: "class", name: "Runeguard", source: "IRONVALE", origin: "homebrew", revision: 2,
  sections: [{ text: "Wardens who carve power into stone." }],
  metadata: {
    hitDie: { count: 1, faces: 12 },
    savingThrows: ["con", "wis"],
    spellcasting: RUNEGUARD_CASTING,
    resources: [{
      key: "rune-charges", label: "Rune Charges",
      capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [{ on: "long", kind: "all" }],
    }],
  },
  choices: [],
  references: [
    { relation: "progression", option: identity(runeSight), level: 1 },
    { relation: "progression", option: identity(runeWard), level: 3 },
    { relation: "progression", option: identity(runicSurge), level: 4 },
  ],
};

export const runeguardCatalog = (): PcCatalogOptionDetail[] => [runeguard, runeSight, runeWard, runicSurge];

const origin = { name: "Runeguard", book: "IRONVALE", catalogId: RUNE_IDS.runeguard, catalogRevision: 1, choices: [] };

/** Tamsin as a Runeguard 3 who acquired the class at revision 1: features, pool and class spell list held. */
export const runeguardTamsin: PcSheet = reprojectSheet(emptyCaster, {
  build: {
    ...emptyCaster.build,
    startingClassId: RUNE_IDS.classId,
    levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, spells: [], hp: { method: "average", value: 7 } })),
    classes: [{ id: RUNE_IDS.classId, origin, level: 3, hitDie: 12, rules: { spellcasting: RUNEGUARD_CASTING } }],
    saves: { con: { rank: "proficient" }, wis: { rank: "proficient" } },
    features: [
      { id: RUNE_IDS.sightFeature, name: "Rune Sight", source: { name: "Rune Sight", book: "IRONVALE", catalogId: RUNE_IDS.runeSight, catalogRevision: 1 }, category: "class", level: 1, choices: [], paragraphs: ["Rune Sight: a Runeguard feature."] },
      { id: RUNE_IDS.wardFeature, name: "Rune Ward", source: { name: "Rune Ward", book: "IRONVALE", catalogId: RUNE_IDS.runeWard, catalogRevision: 1 }, category: "class", level: 3, choices: [], paragraphs: ["Rune Ward: a Runeguard feature."], poolIds: [RUNE_IDS.poolId] },
    ],
    pools: [{
      id: RUNE_IDS.poolId, label: "Rune Charges", capacity: 0, source: origin, resourceKey: "rune-charges",
      scaling: { kind: "formula", by: "classLevel", factor: 2, classId: RUNE_IDS.classId }, recovery: [{ on: "long", kind: "all" }],
    }],
    spellSources: [{ id: RUNE_IDS.sourceId, origin, classId: RUNE_IDS.classId, spells: [] }],
  },
  revisions: { build: 5, play: 2, inventory: 1 },
});
