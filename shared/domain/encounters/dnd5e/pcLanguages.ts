import type { PcCatalogEdition } from "shared/DTO/pcCatalog/types.js";
import type { PcLanguageTable } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "./pcTraining.js";

export type PcLanguageDie = Exclude<PcLanguageTable, "unaffiliated">;

// XPHB p37 and WoW chapter 2. One entry per d12 face. Neither fixed language is rolled.
export const languageRolls: Record<PcLanguageDie, readonly string[]> = {
  standard: ["Common Sign Language", "Draconic", "Dwarvish", "Dwarvish", "Elvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Halfling", "Orc"],
  alliance: ["Common Sign Language", "Darnassian", "Darnassian", "Draconic", "Draenei", "Draenei", "Dwarven", "Dwarven", "Gnomish", "Hara'ni", "Pandaren", "Thalassian"],
  horde: ["Orcish Sign Language", "Draconic", "Goblin", "Forsaken", "Hara'ni", "Pandaren", "Shalassian", "Taur-ahe", "Taur-ahe", "Thalassian", "Vulpera", "Zandali"],
};
export const fixedLanguage: Record<PcLanguageTable, string | undefined> = {
  standard: "Common", alliance: "Common", horde: "Orcish", unaffiliated: undefined,
};

const unique = (all: readonly string[]) => [...new Set(all)];
export const STANDARD_LANGUAGES: Record<PcCatalogEdition, string[]> = {
  "2024": ["Common", ...unique(languageRolls.standard)],
  "2014": ["Common", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"],
};
export const RARE_LANGUAGES: Record<PcCatalogEdition, string[]> = {
  "2024": ["Abyssal", "Celestial", "Deep Speech", "Druidic", "Infernal", "Primordial", "Sylvan", "Thieves' Cant", "Undercommon"],
  "2014": ["Abyssal", "Celestial", "Deep Speech", "Draconic", "Infernal", "Primordial", "Sylvan", "Undercommon"],
};
const alliance = ["Common", ...unique(languageRolls.alliance)];
const horde = ["Orcish", ...unique(languageRolls.horde)];
export const azerothLanguages = { alliance, horde, unaffiliated: unique([...alliance, ...horde]) };
export const azerothRare = [
  "Cyphers of the First Ones", "Druidic", "Eredun", "Furbolg", "Kalimag", "Nathrezim", "Nazja", "Nerglish",
  "Nerubian", "Ogre", "Qiraji", "Shath'Yar", "Thieves' Cant", "Titan", "Vrykul",
];

// WoW p70 names exactly two equivalents. Keep the printed names on the sheet and on existing ownership marks.
export function languageIdentity(name: string): string {
  const key = pcTrainingKey(name);
  return key === "kalimag" ? "primordial" : key === "shath-yar" ? "deep-speech" : key;
}
