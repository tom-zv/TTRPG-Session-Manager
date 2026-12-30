import type { BeastForm } from "shared/DTO/pcSheets/ranger.js";

export type BeastSpecialization = "cunning" | "ferocity" | "tenacity";
export type BeastProperty = "Cleave" | "Slow" | "Graze" | "Sap" | "Vex" | "Push";
export interface Pet {
  name: string;
  form: BeastForm;
  specialization: BeastSpecialization;
  mastery: BeastProperty;
  /** It can be tamed only with a separate ability, which the book leaves to the GM. */
  special?: true;
}
const pet = (name: string, form: BeastForm, specialization: BeastSpecialization, mastery: BeastProperty, special?: true): Pet =>
  ({ name, form, specialization, mastery, ...(special && { special }) });

/** The Hunter's pet families (WoW 35–36). A Serpent is a beast of the land or of the sea, so it has two entries. */
export const PET_FAMILIES = {
  basilisk: pet("Basilisk", "land", "cunning", "Slow"),
  bat: pet("Bat", "sky", "ferocity", "Vex"),
  bear: pet("Bear", "land", "tenacity", "Push"),
  beetle: pet("Beetle", "land", "tenacity", "Sap"),
  "bird-of-prey": pet("Bird of Prey", "sky", "cunning", "Slow"),
  "blood-beast": pet("Blood Beast", "sky", "tenacity", "Slow", true),
  boar: pet("Boar", "land", "cunning", "Sap"),
  camel: pet("Camel", "land", "cunning", "Push"),
  "carrion-bird": pet("Carrion Bird", "sky", "ferocity", "Cleave"),
  cat: pet("Cat", "land", "ferocity", "Graze"),
  courser: pet("Courser", "land", "ferocity", "Graze"),
  crab: pet("Crab", "land", "tenacity", "Slow"),
  crocolisk: pet("Crocolisk", "land", "ferocity", "Slow"),
  direhorn: pet("Direhorn", "land", "tenacity", "Cleave", true),
  dolphin: pet("Dolphin", "sea", "tenacity", "Vex"),
  dragonhawk: pet("Dragonhawk", "sky", "tenacity", "Graze"),
  feathermane: pet("Feathermane", "sky", "tenacity", "Graze", true),
  fox: pet("Fox", "land", "cunning", "Graze"),
  frenzy: pet("Frenzy", "sea", "ferocity", "Cleave"),
  gorilla: pet("Gorilla", "land", "ferocity", "Push"),
  gruffhorn: pet("Gruffhorn", "land", "cunning", "Push"),
  hopper: pet("Hopper", "land", "tenacity", "Graze"),
  hound: pet("Hound", "land", "cunning", "Slow"),
  hydra: pet("Hydra", "land", "tenacity", "Cleave"),
  hyena: pet("Hyena", "land", "cunning", "Cleave"),
  lizard: pet("Lizard", "land", "tenacity", "Cleave"),
  mammoth: pet("Mammoth", "land", "tenacity", "Slow"),
  "mechanized-animal": pet("Mechanized Animal", "land", "cunning", "Sap", true),
  monkey: pet("Monkey", "land", "cunning", "Graze"),
  moth: pet("Moth", "sky", "cunning", "Vex"),
  oxen: pet("Oxen", "land", "tenacity", "Push"),
  raptor: pet("Raptor", "land", "cunning", "Cleave"),
  ray: pet("Ray", "sky", "ferocity", "Vex"),
  riverbeast: pet("Riverbeast", "land", "tenacity", "Cleave"),
  rodent: pet("Rodent", "land", "cunning", "Cleave"),
  scalehide: pet("Scalehide", "land", "ferocity", "Sap"),
  scorpid: pet("Scorpid", "land", "ferocity", "Cleave"),
  "serpent-land": pet("Serpent", "land", "cunning", "Graze"),
  "serpent-sea": pet("Serpent", "sea", "cunning", "Graze"),
  shark: pet("Shark", "sea", "cunning", "Graze"),
  spider: pet("Spider", "land", "ferocity", "Slow"),
  stag: pet("Stag", "land", "tenacity", "Vex"),
  tallstrider: pet("Tallstrider", "land", "ferocity", "Slow"),
  threshadon: pet("Threshadon", "sea", "tenacity", "Sap", true),
  turtle: pet("Turtle", "land", "tenacity", "Sap"),
  wasp: pet("Wasp", "sky", "ferocity", "Cleave"),
  waterfowl: pet("Waterfowl", "land", "tenacity", "Vex"),
  wolf: pet("Wolf", "land", "ferocity", "Slow"),
};
export type PetFamily = keyof typeof PET_FAMILIES;
/** A Serpent of the land and one of the sea are the same family. */
export const sameFamily = (one: PetFamily | undefined, other: PetFamily | undefined) =>
  !!one && !!other && PET_FAMILIES[one].name === PET_FAMILIES[other].name;
export const PET_FAMILY_IDS = Object.keys(PET_FAMILIES) as PetFamily[];

/** What each specialization gives (WoW 35). The beast casts its spell without components, on itself and its Ranger, who
 * must be within the spell's own `range`. The concentration is the beast's, apart from the Ranger's. */
export const SPECIALIZATIONS: Record<BeastSpecialization, { name: string; spell: string; range: "touch" | "30 ft."; concentration?: true }> = {
  cunning: { name: "Cunning", spell: "Freedom of Movement", range: "touch" },
  ferocity: { name: "Ferocity", spell: "Haste", range: "30 ft.", concentration: true },
  tenacity: { name: "Tenacity", spell: "Stoneskin", range: "touch", concentration: true },
};
