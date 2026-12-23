/** Codes match the existing Compendium columns and imported data, including casing. */
export const BUILT_IN_VOCABULARY = {
  damageType: [
    "acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic",
    "piercing", "poison", "psychic", "radiant", "slashing", "thunder",
  ],
  condition: [
    "blinded", "charmed", "deafened", "exhaustion", "frightened", "grappled", "incapacitated",
    "invisible", "paralyzed", "petrified", "poisoned", "prone", "restrained", "stunned", "unconscious", "disease",
  ],
  spellSchool: [
    "abjuration", "conjuration", "divination", "enchantment", "evocation", "illusion", "necromancy", "transmutation",
  ],
  itemCategory: [
    "melee weapon", "ranged weapon", "ammunition", "light armor", "medium armor", "heavy armor",
    "shield", "gear", "tool", "mount", "vehicle", "potion", "scroll", "ring", "rod", "staff",
    "wand", "wondrous item", "treasure", "other",
  ],
  itemRarity: [
    "none", "common", "uncommon", "rare", "very rare", "legendary", "artifact", "varies", "unknown", "unknown (magic)",
  ],
  itemProperty: [
    "Ammunition", "Finesse", "Heavy", "Light", "Loading", "Reach", "Thrown", "Two-Handed", "Versatile",
    "Burst Fire", "Evolving Item", "Reload", "special", "Vestige of Divergence",
  ],
  creatureSize: ["tiny", "small", "medium", "large", "huge", "gargantuan"],
  featureFamily: [
    "AI", "AS", "ED", "EI", "FS:B", "FS:F", "FS:P", "FS:R", "MM", "MV:B", "PB", "RN", "RP",
    "G", "O", "FS", "EB", "D", "DG", "FS:DH", "PSI:T", "PSI:D",
  ],
} as const;

export type VocabularyKind = keyof typeof BUILT_IN_VOCABULARY;
export type SourceEdition = "2014" | "2024";

export interface Dnd5eSource {
  code: string;
  name: string;
  kind: "official" | "homebrew";
  edition: SourceEdition | null;
  createdAt: string;
  /** Live entities, spells, items and options on this source. Only the list endpoint sets it. */
  recordCount?: number;
}

export interface VocabularyTerm {
  kind: VocabularyKind;
  code: string;
  label: string;
  builtIn: boolean;
  position: number;
}

export interface SourceInput {
  name: string;
  edition?: SourceEdition | null;
}

export type SourceCreateInput = SourceInput & { code: string };
export type SourceUpdateInput = SourceInput & { code?: string };

export interface VocabularyTermInput {
  label: string;
  position?: number;
}

export type VocabularyTermUpdateInput = VocabularyTermInput & { code?: string };
