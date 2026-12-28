import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import {
  PALADIN_OATHS, PALADIN_TRAITS, ebonFeature, paladinStyle, type PaladinGrant, type PaladinOath, type PaladinTrait,
} from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";

import { asArray, isRecord } from "./primitives.js";
import type { UpstreamRecord } from "./copy.js";

// Match immutable import keys. An older oath paired with the revised class still references
// its original PHB feature rows. The WoW class uses the PHB 2024 progression.
const books: Record<PaladinOath, string> = {
  devotion: "xphb", glory: "xphb", ancients: "xphb", vengeance: "xphb", genies: "frhof", holy: "wow", ebon: "wow",
  crown: "scag", conquest: "xge", redemption: "xge", watchers: "tce", oathbreaker: "dmg",
};
const grants = new Map<string, PaladinGrant>([["class:paladin|xphb", "paladin"], ["class:paladin|wow", "paladin"],
  ["class:death knight|wow", "deathKnight"], ["classFeature:faithful steed|death knight|wow|5|wow", "steed"]]);
for (const key of Object.keys(PALADIN_OATHS) as PaladinOath[]) {
  const name = PALADIN_OATHS[key].toLowerCase();
  if (key === "ebon") {
    grants.set(`subclass:${name}|death knight|wow|wow`, key);
    continue;
  }
  grants.set(`subclass:${name}|paladin|xphb|${books[key]}`, key);
  if (books[key] === "xphb") grants.set(`subclass:${name}|paladin|xphb|${key === "glory" ? "tce" : "phb"}`, "supersededOath");
  if (key === "holy" || key === "devotion" || key === "vengeance") grants.set(`subclass:${name}|paladin|wow|wow`, key);
}
for (const key of Object.keys(PALADIN_TRAITS) as PaladinTrait[]) {
  const { name, level, oath } = PALADIN_TRAITS[key];
  if (paladinStyle(key)) {
    grants.set(`feat:${name.toLowerCase()}|${key === "arcane" ? "au" : "xphb"}`, key);
    continue;
  }
  if (oath === "ebon") {
    grants.set(`subclassFeature:${name.toLowerCase()}|death knight|wow|ebon blade|wow|${level}|wow`, key);
    continue;
  }
  if (ebonFeature(key)) {
    grants.set(`classFeature:${name.toLowerCase()}|death knight|wow|${level}|wow`, key);
    continue;
  }
  if (!oath) {
    grants.set(`classFeature:${name.toLowerCase()}|paladin|xphb|${level}|xphb`, key);
    continue;
  }
  const book = books[oath];
  const base = ["xphb", "frhof", "wow"].includes(book) ? "xphb" : "phb";
  grants.set(`subclassFeature:${name.toLowerCase()}|paladin|${base}|${PALADIN_OATHS[oath].toLowerCase()}|${book}|${level}|${book}`, key);
}

export function paladinGrants(key: string, metadata: PcCatalogMetadata) {
  const rule = grants.get(key);
  if (rule) metadata.paladin = rule;
}

// These are the columns of one oath table. The rune on a weapon changes during play,
// so retain all fixed links and project just the currently inscribed column.
export function paladinSpellGroups(key: string, rows: UpstreamRecord[]): UpstreamRecord[] {
  if (grants.get(key) !== "ebon" || !rows.length) return rows;
  const prepared: Record<string, unknown[]> = {};
  for (const row of rows) {
    if (!isRecord(row.prepared)) return rows;
    for (const [level, group] of Object.entries(row.prepared)) {
      prepared[level] = [...new Set([...(prepared[level] ?? []), ...asArray(group)])];
    }
  }
  return [{ ability: "cha", prepared }];
}
