import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import {
  PALADIN_OATHS, PALADIN_TRAITS, paladinStyle, type PaladinGrant, type PaladinOath, type PaladinTrait,
} from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";

// Match immutable import keys. An older oath paired with the revised class still references
// its original PHB feature rows. The WoW class uses the PHB 2024 progression.
const books: Record<PaladinOath, string> = {
  devotion: "xphb", glory: "xphb", ancients: "xphb", vengeance: "xphb", genies: "frhof", holy: "wow",
  crown: "scag", conquest: "xge", redemption: "xge", watchers: "tce", oathbreaker: "dmg",
};
const grants = new Map<string, PaladinGrant>([["class:paladin|xphb", "paladin"], ["class:paladin|wow", "paladin"]]);
for (const key of Object.keys(PALADIN_OATHS) as PaladinOath[]) {
  const name = PALADIN_OATHS[key].toLowerCase();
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
