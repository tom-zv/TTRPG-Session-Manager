import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcClass, type PcFeature, type PcOrigin, type PcTiming } from "shared/DTO/pcSheets/types.js";

/** A rule belongs to the acquired printing, not to a display name or a character's total level. */
export const PALADIN_OATHS = {
  devotion: "Devotion", glory: "Glory", ancients: "Ancients", vengeance: "Vengeance", genies: "Noble Genies", holy: "Holy", ebon: "Ebon Blade",
  crown: "Crown", conquest: "Conquest", redemption: "Redemption", watchers: "Watchers", oathbreaker: "Oathbreaker",
} as const;
export type PaladinOath = keyof typeof PALADIN_OATHS;

const trait = (name: string, level: number, oath?: PaladinOath, timing?: PcTiming) => ({ name, level, oath, timing });
export const PALADIN_TRAITS = {
  hands: trait("Lay on Hands", 1, undefined, "bonus action"),
  casting: trait("Spellcasting", 1),
  mastery: trait("Weapon Mastery", 1),
  style: trait("Fighting Style", 2),
  blessed: trait("Blessed Warrior", 2),
  arcane: trait("Arcane Warrior", 2),
  greatWeapon: trait("Great Weapon Fighting", 2),
  intercept: trait("Interception", 2, undefined, "reaction"),
  protect: trait("Protection", 2, undefined, "reaction"),
  twoWeapons: trait("Two-Weapon Fighting", 2),
  unarmed: trait("Unarmed Fighting", 2),
  smite: trait("Paladin's Smite", 2),
  channel: trait("Channel Divinity", 3),
  sense: trait("Divine Sense", 3, undefined, "bonus action"),
  extraAttack: trait("Extra Attack", 5),
  steed: trait("Faithful Steed", 5),
  protection: trait("Aura of Protection", 6),
  abjure: trait("Abjure Foes", 9, undefined, "action"),
  courage: trait("Aura of Courage", 10),
  radiant: trait("Radiant Strikes", 11),
  restoring: trait("Restoring Touch", 14),
  expansion: trait("Aura Expansion", 18),

  coil: trait("Death Coil", 1, undefined, "bonus action"),
  runicSmite: trait("Runic Smite", 2),
  runicStrikes: trait("Runic Strikes", 11),
  improvedCoil: trait("Improved Death Coil", 14),
  runeforging: trait("Runeforging", 3, "ebon", "other"),
  runicPower: trait("Runic Power", 3, "ebon", "other"),
  deathly: trait("Aura of Deathly Endurance", 7, "ebon"),
  runicMastery: trait("Runic Mastery", 15, "ebon"),
  horsemen: trait("Aspect of the Horsemen", 20, "ebon", "bonus action"),

  sacredWeapon: trait("Sacred Weapon", 3, "devotion", "other"),
  devotionAura: trait("Aura of Devotion", 7, "devotion"),
  smiteProtection: trait("Smite of Protection", 15, "devotion"),
  nimbus: trait("Holy Nimbus", 20, "devotion", "bonus action"),
  inspiring: trait("Inspiring Smite", 3, "glory", "other"),
  athlete: trait("Peerless Athlete", 3, "glory", "bonus action"),
  alacrity: trait("Aura of Alacrity", 7, "glory"),
  gloriousDefense: trait("Glorious Defense", 15, "glory", "reaction"),
  legend: trait("Living Legend", 20, "glory", "bonus action"),
  wrath: trait("Nature's Wrath", 3, "ancients", "action"),
  warding: trait("Aura of Warding", 7, "ancients"),
  sentinel: trait("Undying Sentinel", 15, "ancients", "other"),
  elder: trait("Elder Champion", 20, "ancients", "bonus action"),
  vow: trait("Vow of Enmity", 3, "vengeance", "other"),
  relentless: trait("Relentless Avenger", 7, "vengeance", "reaction"),
  soul: trait("Soul of Vengeance", 15, "vengeance", "reaction"),
  angel: trait("Avenging Angel", 20, "vengeance", "bonus action"),

  elemental: trait("Elemental Smite", 3, "genies", "other"),
  dao: trait("Dao's Crush", 3, "genies"),
  djinni: trait("Djinni's Escape", 3, "genies"),
  efreeti: trait("Efreeti's Fury", 3, "genies"),
  marid: trait("Marid's Surge", 3, "genies"),
  shielding: trait("Aura of Elemental Shielding", 7, "genies"),
  rebuke: trait("Elemental Rebuke", 15, "genies", "reaction"),
  scion: trait("Noble Scion", 20, "genies", "bonus action"),
  beacon: trait("Beacon of Light", 3, "holy", "action"),
  lightbringer: trait("Lightbringer's Aura", 7, "holy"),
  infusion: trait("Infusion of Light", 15, "holy"),
  deliverance: trait("Holy Deliverance", 20, "holy", "bonus action"),

  challenge: trait("Champion Challenge", 3, "crown", "bonus action"),
  tide: trait("Turn the Tide", 3, "crown", "bonus action"),
  allegiance: trait("Divine Allegiance", 7, "crown", "reaction"),
  unyielding: trait("Unyielding Spirit", 15, "crown"),
  exalted: trait("Exalted Champion", 20, "crown", "action"),
  presence: trait("Conquering Presence", 3, "conquest", "action"),
  guided: trait("Guided Strike", 3, "conquest", "other"),
  conquestAura: trait("Aura of Conquest", 7, "conquest"),
  scornful: trait("Scornful Rebuke", 15, "conquest"),
  invincible: trait("Invincible Conqueror", 20, "conquest", "action"),
  peace: trait("Emissary of Peace", 3, "redemption", "bonus action"),
  violent: trait("Rebuke the Violent", 3, "redemption", "reaction"),
  guardian: trait("Aura of the Guardian", 7, "redemption", "reaction"),
  spirit: trait("Protective Spirit", 15, "redemption"),
  emissary: trait("Emissary of Redemption", 20, "redemption"),
  will: trait("Watcher's Will", 3, "watchers", "action"),
  extraplanar: trait("Abjure the Extraplanar", 3, "watchers", "action"),
  sentinelAura: trait("Aura of the Sentinel", 7, "watchers"),
  vigilant: trait("Vigilant Rebuke", 15, "watchers", "reaction"),
  bulwark: trait("Mortal Bulwark", 20, "watchers", "bonus action"),
  control: trait("Control Undead", 3, "oathbreaker", "action"),
  dreadful: trait("Dreadful Aspect", 3, "oathbreaker", "action"),
  hate: trait("Aura of Hate", 7, "oathbreaker"),
  supernatural: trait("Supernatural Resistance", 15, "oathbreaker"),
  dread: trait("Dread Lord", 20, "oathbreaker", "action"),
} as const;
export type PaladinTrait = keyof typeof PALADIN_TRAITS;
export const PALADIN_STYLES = ["blessed", "arcane", "greatWeapon", "intercept", "protect", "twoWeapons", "unarmed"] as const;
export const paladinStyle = (key: PaladinTrait) => PALADIN_STYLES.some(style => style === key);
export const CANTRIP_STYLES = ["blessed", "arcane"] as const;
export type CantripStyle = typeof CANTRIP_STYLES[number];
export const cantripList = (rule: CantripStyle) => rule === "arcane" ? "Wizard" : "Cleric";
export const cantripLevel = (build: PcBuild, entry: PcClass, rule: CantripStyle) =>
  rule === "arcane" ? build.classes.reduce((total, row) => total + row.level, 0) : entry.level;
export type PaladinGrant = "paladin" | "deathKnight" | "supersededOath" | PaladinOath | PaladinTrait;
export const PALADIN_GRANTS = ["paladin", "deathKnight", "supersededOath", ...Object.keys(PALADIN_OATHS), ...Object.keys(PALADIN_TRAITS)];
export const PALADIN_MARK = `${PC_EFFECT_MARK}paladin=`;

export function paladinMarks(option: PcCatalogOptionDetail): string[] {
  const rule = option.metadata.paladin;
  return rule && rule !== "supersededOath" && option.origin === "imported" ? [PALADIN_MARK + rule] : [];
}

function grant(origin?: PcOrigin) {
  return origin?.applied?.find(mark => mark.startsWith(PALADIN_MARK))?.slice(PALADIN_MARK.length);
}

export function paladinTrait(feature: PcFeature): PaladinTrait | undefined {
  const key = grant(feature.source);
  return key && Object.hasOwn(PALADIN_TRAITS, key) ? key as PaladinTrait : undefined;
}

export const deathKnight = (entry: Pick<PcClass, "origin">) => grant(entry.origin) === "deathKnight";
export const ebonFeature = (key: PaladinTrait) => key === "coil" || key === "improvedCoil" || key === "runicSmite" || key === "runicStrikes";
const replaced = (key: PaladinTrait) => key === "hands" || key === "restoring" || key === "smite" || key === "radiant";

export interface Paladin {
  entry: PcClass;
  oath?: PaladinOath;
  traits: Partial<Record<PaladinTrait, PcFeature>>;
}

/** Losing the feature, its class link, the oath or the required level removes its actions. */
export function paladinOf(build: PcBuild): Paladin | undefined {
  const entry = build.classes.find(row => grant(row.origin) === "paladin" || deathKnight(row));
  if (!entry) return undefined;
  const key = grant(entry.subclass);
  const hero = deathKnight(entry);
  const oath = key && entry.level >= 3 && (key === "ebon") === hero && Object.hasOwn(PALADIN_OATHS, key) ? key as PaladinOath : undefined;
  const traits: Paladin["traits"] = {};
  for (const feature of build.features) {
    if (feature.classId !== entry.id) continue;
    const rule = paladinTrait(feature);
    if (!rule || (hero ? replaced(rule) : ebonFeature(rule))) continue;
    if (paladinStyle(rule) && feature.category !== "feat") continue;
    if (rule === "blessed" && (feature.from?.ref !== `class:${entry.id}` || feature.from.choice !== "featProgression-1-2")) continue;
    const printed = PALADIN_TRAITS[rule];
    if (printed.level <= entry.level && (!printed.oath || printed.oath === oath)) traits[rule] ??= feature;
  }
  return { entry, oath, traits };
}
