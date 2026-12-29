import type { PcCatalogBranch, PcCatalogDefense, PcCatalogEdition, PcCatalogMetadata, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { ARMOR_PLAN, ITEM_PLANS, REPLICATED_ITEM } from "./itemPlans.js";

// ─── Benefits upstream states only in a feature's rules text, by catalog key (15) ─────
// Each entry is one reviewed record of the pinned data (discovery, Additional keyed cases): its class, subclass,
// feature, level and source are the key, never its wording. A record that is not listed keeps its text. The
// converter turns each entry into fixed grants, a substitute asked only when its primary was held before the
// option (policy 1), finite picks, fixed defenses and an attunement limit, in the option's own edition.

/**
 * A fixed training grant. Its `grantId` names it, so a substitute can stand in for it, and its owner's `grant.` mark records
 * what it gave, so a refresh that drops it releases that (15-R4). Every fixed grant here has one.
 */
export type FixedTraining = Pick<PcCatalogProficiency, "kind" | "value" | "label" | "source"> & { grantId: string };

/** Where a pick takes its values: a list of the option's edition, any skill, or a printed list. */
export type PickPool =
  | "anyArtisansTool" | "anyGamingSet" | "anyTool" | "anyHandbookTool" | "anyWeapon" | "anyLanguage" | "anySkill"
  | { weapons: readonly string[] } | { skills: readonly string[] } | { saves: readonly PcAbility[] } | { languages: readonly string[] } | { resistances: readonly string[] };

export interface FeaturePick {
  key: string;
  label: string;
  count?: number;
  /** One choice over every pool named ("a skill or a language"). */
  from: readonly PickPool[];
  /** For a book the source lists do not place in an edition: the edition of the class it prints for. */
  edition?: PcCatalogEdition;
  /** Offer only what the character does not hold yet. */
  untrained?: true;
  /** The skill's Expertise, for a skill the character is proficient in. */
  expertise?: true;
}

/** One answer of a saved question, with what the sheet gives for it. None of these: the rules text alone uses the answer. */
export interface SavedAlternative {
  /** The label's key, unless the label is a sentence. */
  id?: string;
  label: string;
  /** Damage types, with a note when they hold only in part. */
  resistance?: string | readonly string[];
  conditionNote?: string;
  /** Proficiency in this saving throw. */
  save?: PcAbility;
  /** Proficiency in `to` instead of the one in `from`, while the answer is held. */
  saveSwap?: { from: PcAbility; to: PcAbility };
  /** Feet added to the walking speed. */
  speed?: number;
  sense?: Omit<NonNullable<PcCatalogMetadata["senseEffects"]>[number], "grantId" | "branch">;
  walking?: "climb" | "swim";
  /** The class's casting ability with this answer, and the class lists its spell picks then come from. */
  casting?: { ability: PcAbility; classes: readonly string[] };
  cantrip?: { name: string; source: string; ability: PcAbility };
  /** What the player types to complete the answer. */
  typed?: string;
  /** The name of that typed question, where several questions offer the same answer. */
  typedLabel?: string;
  /** The level that opens the answer: the class's, for an option that follows one. */
  level?: number;
  /** Picks asked with this answer alone. */
  picks?: readonly FeaturePick[];
  /** The benefit gives this answer something the record holds beside its questions (`armorBonus`, `attackBonus`, `uses`, `unarmedBranches`). */
  effect?: true;
}

export interface SavedQuestion {
  id: string;
  /** Says when the answer may change, where the book lets it. */
  label: string;
  /** Another option asks for the same thing with this ID: an answer given there is marked here. */
  distinct?: true;
  /** The character level that asks it. */
  level?: number;
  /** The other question whose answer this one leaves out. */
  except?: string;
  /** Another question's answer while which this one is not asked. */
  unless?: PcCatalogBranch;
  /** Questions here and on other options with IDs `<list>-…` that choose from one list, each entry once. */
  list?: string;
  alternatives: ReadonlyArray<string | SavedAlternative>;
}

export interface FeatureBenefit {
  fixed?: readonly FixedTraining[];
  /** For each named fixed grant, one other value of the same destination when the character held it already. */
  instead?: ReadonlyArray<{ grantId: string; key: string; label: string; from: readonly PickPool[] }>;
  /** Picks in the option's edition. A pick never offers a value the record itself grants. */
  picks?: readonly FeaturePick[];
  /** Choices the record's fields already ask whose picks the text gives Expertise. */
  expertisePicks?: readonly string[];
  /** A permanent resistance, immunity or condition immunity. A note qualifies it, never a use that is switched on. */
  defenses?: ReadonlyArray<{ category: PcCatalogDefense; value: string; conditionNote?: string }>;
  /** A permanent sense: a range of its own, or one added to what the character has. */
  senses?: ReadonlyArray<Omit<NonNullable<PcCatalogMetadata["senseEffects"]>[number], "grantId">>;
  /**
   * Questions the book asks in its text, one answer each. An answer that gives nothing says so (`textOnly`), except on a
   * record with fixed training: there it repeats that training, which the record gives whatever the answer.
   */
  saved?: readonly SavedQuestion[];
  /** A permanent speed of its own, in feet. */
  speeds?: Readonly<Record<string, number>>;
  /** A permanent speed equal to the walking speed. */
  walking?: ReadonlyArray<"climb" | "swim">;
  /** A permanent bonus to speeds the character has. */
  speedBonus?: NonNullable<PcCatalogMetadata["speedBonus"]>;
  /** The effect belongs to one item the player picks from Gear. */
  itemPick?: NonNullable<PcCatalogMetadata["itemPick"]>;
  /** Rules for the attacks of equipped weapons. */
  weaponRules?: NonNullable<PcCatalogMetadata["weaponRules"]>;
  /** Unarmed strikes and natural attacks. */
  unarmedRules?: NonNullable<PcCatalogMetadata["unarmedRules"]>;
  unarmedBranches?: NonNullable<PcCatalogMetadata["unarmedBranches"]>;
  /** The ability the player sets for the save DC of a trait that casts nothing. The sheet shows the DC with the record's own spells. */
  saveAbility?: { label: string; from: readonly PcAbility[] };
  armorBonus?: NonNullable<PcCatalogMetadata["armorBonus"]>;
  attackBonus?: NonNullable<PcCatalogMetadata["attackBonus"]>;
  /** Limited uses the text gives with one answer. */
  uses?: ReadonlyArray<NonNullable<PcCatalogMetadata["resources"]>[number]>;
  /** Attacks per Attack action from each of these class levels on, a total and never an addition. */
  attacks?: ReadonlyArray<readonly [level: number, attacks: number]>;
  /** The same for the pact weapon only. */
  pactWeaponAttacks?: number;
  /** "One extra cantrip" from this class's spell list, on top of what the class table gives. */
  extraCantrip?: "Cleric" | "Druid";
  /** The number of items the character can attune to: a limit, never an addition. */
  attunementLimit?: number;
}

/** `<kind>-<value key>`, as a parent grant a child replaces is named (`weapon-martial`, `skill-insight`, `tool-smith-s-tools`). */
const fixed = (kind: "weapon" | "armor" | "skill" | "tool" | "language", label: string, source?: "XPHB" | "PHB"): FixedTraining => ({
  kind, value: kind === "language" ? pcTrainingKey(label) : label.toLowerCase(), label, ...(source ? { source } : {}), grantId: `${kind}-${pcTrainingKey(label)}`,
});
const tool = (label: string, source: "XPHB" | "PHB"): FixedTraining => fixed("tool", label, source);
const save = (ability: PcAbility, label: string): FixedTraining => ({ kind: "save", value: ability, label, grantId: `save-${ability}` });
const ALL_SAVES: readonly [PcAbility, string][] = [
  ["str", "Strength"], ["dex", "Dexterity"], ["con", "Constitution"], ["int", "Intelligence"], ["wis", "Wisdom"], ["cha", "Charisma"],
];

/** "If you already have this proficiency, you gain proficiency with one other type of Artisan's Tools of your choice." */
const artisanTools = (...tools: FixedTraining[]): FeatureBenefit => ({
  fixed: tools,
  instead: tools.map((entry, index) => ({
    grantId: entry.grantId, key: tools.length > 1 ? `tool-instead-${index + 1}` : "tool-instead",
    label: `Another artisan's tool instead of ${entry.label}`, from: ["anyArtisansTool"],
  })),
});

type ItemPick = NonNullable<PcCatalogMetadata["itemPick"]>;
const infusion = (items: ItemPick["items"], gives: Omit<ItemPick, "bond" | "items">): FeatureBenefit => ({ itemPick: { bond: "infusion", items, ...gives } });
/** "The bonus increases to +2 when you reach 10th level in this class." */
const PLUS_TWO_FROM_TEN = { amount: 1, raised: { level: 10, amount: 2 } } as const;

const MARTIAL = fixed("weapon", "Martial");
/** EFA Artillerist's "Martial Ranged weapons": the 2024 martial ranged weapons of the pinned items (items-base.json). */
const MARTIAL_RANGED: FixedTraining[] = ["Blowgun", "Hand Crossbow", "Heavy Crossbow", "Longbow", "Musket", "Pistol"]
  .map(label => fixed("weapon", label, "XPHB"));
/** XPHB Fighter's level-1 skill list (class/class-fighter.json, startingProficiencies). */
const FIGHTER_SKILLS = ["acrobatics", "animal handling", "athletics", "history", "insight", "intimidation", "persuasion", "perception", "survival"];
const PSYCHIC: FeatureBenefit = { defenses: [{ category: "resistances", value: "psychic" }] };
const ALL_SAVING_THROWS: FeatureBenefit = { fixed: ALL_SAVES.map(([ability, label]) => save(ability, label)) };
/** Wisdom saves, or Intelligence or Charisma when Wisdom is held already (Iron Mind, Elegant Courtier). */
const WISDOM_OR: FeatureBenefit = { fixed: [save("wis", "Wisdom")], instead: [{ grantId: "save-wis", key: "save-instead", label: "A saving throw instead of Wisdom", from: [{ saves: ["int", "cha"] }] }] };
const TOOL_PICK: FeaturePick = { key: "tool-1", label: "Choose 1 artisan's tool", from: ["anyArtisansTool"] };
const WOODCARVER = tool("Woodcarver's Tools", "XPHB");

const grant = (...entries: FixedTraining[]): FeatureBenefit => ({ fixed: entries });
const pick = (key: string, label: string, from: readonly PickPool[], count?: number): FeaturePick => ({ key, label, from, ...(count ? { count } : {}) });
const skill = (label: string) => fixed("skill", label);
const language = (label: string) => fixed("language", label);
const HEAVY = fixed("armor", "Heavy");
const MEDIUM = fixed("armor", "Medium");
const LIGHT = fixed("armor", "Light");
const SHIELD = fixed("armor", "Shield");
const SIMPLE = fixed("weapon", "Simple");
/** FRHoF Bladesinger: the 2024 martial melee weapons without the Two-Handed or Heavy property (items-base.json). */
const BLADESINGER_WEAPONS = ["Battleaxe", "Flail", "Longsword", "Morningstar", "Rapier", "Scimitar", "Shortsword", "Trident", "War Pick", "Warhammer", "Whip"]
  .map(label => fixed("weapon", label, "XPHB"));
/** TCE p. 76: the 2014 melee weapons without the two-handed property (items-base.json). */
const ONE_HANDED_MELEE = ["Battleaxe", "Club", "Dagger", "Flail", "Handaxe", "Javelin", "Lance", "Light Hammer", "Longsword", "Mace", "Morningstar",
  "Quarterstaff", "Rapier", "Scimitar", "Shortsword", "Sickle", "Spear", "Trident", "War Pick", "Warhammer", "Whip"];
/** XPHB level-1 skill lists (class/class-cleric.json and class-monk.json, startingProficiencies). */
const CLERIC_SKILLS = ["history", "insight", "medicine", "persuasion", "religion"];
const MONK_SKILLS = ["acrobatics", "athletics", "history", "insight", "religion", "stealth"];
const TWO_LANGUAGES = pick("language-1", "Choose 2 languages", ["anyLanguage"], 2);
const ONE_LANGUAGE = pick("language-1", "Choose 1 language", ["anyLanguage"]);
const skillPick = (skills: readonly string[], count = 1) => pick("skill-1", count > 1 ? `Choose ${count} skills` : "Choose a skill", [{ skills }], count);
const savePick = (saves: readonly PcAbility[], untrained?: true): FeaturePick =>
  ({ ...pick("save-1", "Choose a saving throw", [{ saves }]), ...(untrained ? { untrained } : {}) });
/** The cavalier's and samurai's one pick: a skill from the list, or a language instead. */
const skillOrLanguage = (...skills: string[]): FeatureBenefit => ({ picks: [pick("skill-language-1", "Choose a skill or a language", [{ skills }, "anyLanguage"])] });
/** FTD p13, p15: "Draconic or one other language of your choice", for PHB classes. */
const DRACONIC_OR_ANOTHER: FeatureBenefit = { picks: [{ ...ONE_LANGUAGE, edition: "2014" }] };
const SIDEKICK = "classFeature:bonus proficiencies";
const role = (label: string, ability: PcAbility, ...classes: string[]): SavedAlternative => ({
  id: label.toLowerCase(), label: `${label} (${classes.join(" and ")} spells)`, casting: { ability, classes },
});
const SCHOOLS = ["Abjuration", "Conjuration", "Divination", "Enchantment", "Evocation", "Illusion", "Necromancy", "Transmutation"];
/**
 * WoW p18 sends Deft Explorer to the language tables of WoW chapter 2, which the pinned data does not hold. These are
 * the other languages its WoW records name (class-demonhunter.json, bestiary-wow.json), beside the 2024 list.
 */
const WOW_LANGUAGES = [
  "Darnassian", "Eredun", "Forsaken", "Furbolg", "Kalimag", "Moonkin", "Nathrezim", "Nazja", "Nerglish", "Nerubian",
  "Ogre", "Quilboar", "Shath'Yar", "Taur-ahe", "Thalassian",
];

type Defense = NonNullable<FeatureBenefit["defenses"]>[number];
type Sense = NonNullable<FeatureBenefit["senses"]>[number];
const defenses = (category: PcCatalogDefense, values: readonly string[], conditionNote?: string): Defense[] =>
  values.map(value => ({ category, value, ...(conditionNote ? { conditionNote } : {}) }));
const resist = (...values: string[]) => defenses("resistances", values);
const immune = (...values: string[]) => defenses("immunities", values);
const unaffected = (...values: string[]) => defenses("conditionImmunities", values);
const traits = (...entries: Defense[][]): FeatureBenefit => ({ defenses: entries.flat() });
const sense = (name: Sense["sense"], distance: number, mode: Sense["mode"] = "absolute"): Sense => ({ sense: name, mode, distance });
const senses = (...entries: Sense[]): FeatureBenefit => ({ senses: entries });
const faster = (amount: number, when?: "noHeavyArmor" | "armor"): FeatureBenefit => ({ speedBonus: { amount, modes: ["walk"], ...(when ? { when } : {}) } });
const unarmed = (...unarmedRules: NonNullable<FeatureBenefit["unarmedRules"]>): FeatureBenefit => ({ unarmedRules });
const attacks = (...from: NonNullable<FeatureBenefit["attacks"]>): FeatureBenefit => ({ attacks: from });
/** The steps as a class-level table from level one, 1 before the first. */
export const attacksByLevel = (from: NonNullable<FeatureBenefit["attacks"]>): number[] =>
  Array.from({ length: from[from.length - 1][0] }, (_, index) => from.reduce((count, [level, next]) => level <= index + 1 ? next : count, 1));
const asWalking = (...walking: ("climb" | "swim")[]): FeatureBenefit => ({ walking });
const ask = (id: string, label: string, alternatives: SavedQuestion["alternatives"]): FeatureBenefit => ({ saved: [{ id, label, alternatives }] });
const resisting = (types: readonly string[], conditionNote?: string): SavedAlternative[] =>
  types.map(type => ({ label: type.charAt(0).toUpperCase() + type.slice(1), resistance: type, ...(conditionNote ? { conditionNote } : {}) }));
const ELEMENTS = ["acid", "cold", "fire", "lightning", "thunder"];
/** "One damage type": every one, Force last so a list can leave it out. */
const DAMAGE_TYPES = [...ELEMENTS, "bludgeoning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "force"];
const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
/** Both printings of the feat, taken once per damage type. */
const ELEMENTAL_ADEPT: FeatureBenefit = { saved: [{ id: "elemental-adept", label: "Choose a damage type", distinct: true,
  alternatives: ["Acid", "Cold", "Fire", "Lightning", "Thunder"] }] };
const COMPANION = ask("primal-companion", "Choose the beast's form (can change after a Long Rest)", ["Beast of the Land", "Beast of the Sea", "Beast of the Sky"]);
/** PHB p91: one more of each at later levels, by a feature of its own. */
const FAVORED_ENEMY: SavedQuestion = { id: "favored-enemy", label: "Choose a favored enemy", distinct: true, alternatives: [
  "Aberrations", "Beasts", "Celestials", "Constructs", "Dragons", "Elementals", "Fey", "Fiends", "Giants", "Monstrosities", "Oozes", "Plants", "Undead",
  { label: "Two humanoid races", typed: "Name two races of humanoid, such as gnolls and orcs." },
] };
const FAVORED_TERRAIN: SavedQuestion = { id: "favored-terrain", label: "Choose a favored terrain", distinct: true,
  alternatives: ["Arctic", "Coast", "Desert", "Forest", "Grassland", "Mountain", "Swamp", "Underdark"] };
const ENEMY_LANGUAGE = pick("language-1", "Choose a language your favored enemy speaks, if it speaks one", ["anyLanguage"]);
/** One proficiency the character lacks, replaced by the next pick. */
const WHISPERS: FeatureBenefit = { picks: [{
  ...pick("whispers-1", "Choose a skill or tool you lack (can change after a Short or Long Rest)", ["anySkill", "anyTool"]), untrained: true,
}] };
/** Trance of the later books (AAG, MPMM): training from the Player's Handbook lists of 2014 that lasts until the next long rest. */
const LONG_REST = "can change after a Long Rest";
const PHB_WEAPON_OR_TOOL = { from: ["anyWeapon", "anyHandbookTool"], edition: "2014" } as const;
const trance = (count?: number): FeaturePick => ({
  ...PHB_WEAPON_OR_TOOL, key: "trance-1", ...(count ? { count, untrained: true } : {}),
  label: count ? `Trance: choose ${count} weapons or tools you lack (${LONG_REST})` : `Trance: choose a weapon or tool (${LONG_REST})`,
});
const saveAbility = (feature: string, ...from: PcAbility[]) => ({ label: `Ability for the save DC of ${feature}`, from });
/** The season decides what Fey Step does from level 3, which stays text. */
const SEASON: SavedQuestion = { id: "season", label: `Choose your season (${LONG_REST})`, alternatives: ["Autumn", "Winter", "Spring", "Summer"] };
const MENTAL: PcAbility[] = ["int", "wis", "cha"];
/** VRGR p16, p20. The earlier race is not on the sheet any more, so what it gave stays the player's to keep. */
const ANCESTRAL_LEGACY: SavedQuestion = { id: "ancestral-legacy", label: "Ancestral Legacy", alternatives: [
  { label: "Two skills", picks: [pick("ancestral-legacy-skills", "Ancestral Legacy: choose 2 skills", ["anySkill"], 2)] },
  { id: "keep-earlier", label: "Keep your earlier race's skills and climb, fly and swim speeds (keep or add them by hand)" },
] };
/** GGR p20. The enhancements of level 1 are offered again at 5, less the one taken. */
const ENHANCEMENTS: (string | SavedAlternative)[] = ["Manta Glide", { label: "Nimble Climber", walking: "climb" }, { label: "Underwater Adaptation", walking: "swim" }];
const later = (alternativeId: string) => ({ groupId: "enhancement-5", alternativeId });
const SIMIC: FeatureBenefit = {
  saved: [
    { id: "enhancement-1", label: "Choose an animal enhancement", alternatives: ENHANCEMENTS },
    { id: "enhancement-5", label: "Choose a second animal enhancement", level: 5, except: "enhancement-1", alternatives: [
      ...ENHANCEMENTS, { label: "Grappling Appendage", effect: true }, { label: "Carapace", effect: true }, { label: "Acid Spit", effect: true },
    ] },
  ],
  unarmedRules: ["grapplingAppendage6", "acidSpit"],
  unarmedBranches: { grapplingAppendage6: later("grappling-appendage"), acidSpit: later("acid-spit") },
  armorBonus: { when: "notHeavy", amount: 1, branch: later("carapace") },
  uses: [{
    key: "acid-spit", label: "Acid Spit", branch: later("acid-spit"),
    capacity: { kind: "formula", by: "characterLevel", factor: 0, ability: "con", minimum: 1 }, recovery: [{ on: "long", kind: "all" }],
  }],
};
const PHYSICAL = ["bludgeoning", "piercing", "slashing"];
const NONMAGICAL = "From nonmagical attacks";
const CONSCIOUS = "While conscious";
/** The 2024 Aura of Protection is inactive while its Paladin is Incapacitated. */
const AURA = "In your Aura of Protection, inactive while Incapacitated";
/** "Poison and disease": the damage type, the condition and disease. */
const POISON_AND_DISEASE = traits(immune("poison"), unaffected("poisoned", "disease"));

// Lunar Sorcery's level 6 Waxing and Waning changes it sooner.
const LUNAR_PHASE = `Choose your lunar phase (${LONG_REST}, or from level 6 also as a Bonus Action for 1 Sorcery Point)`;
const SHORT_OR_LONG_REST = "can change after a Short or Long Rest";
const resistanceChoice = (types: readonly string[], conditionNote?: string) =>
  ask("damage-resistance", `Choose a damage type to resist (${SHORT_OR_LONG_REST})`, resisting(types, conditionNote));
const NOT_CARRIED: SavedAlternative = { label: "Not carried" };
/** PHB p119: one benefit of the stone, while it is carried. */
const PHB_STONE: SavedQuestion = { id: "stone-benefit", label: "Choose your stone's benefit (can change when you cast a transmutation spell of level 1 or higher)", alternatives: [
  { id: "darkvision", label: "Darkvision 60 ft.", sense: { sense: "darkvision", mode: "absolute", distance: 60 } },
  { id: "speed", label: "Speed +10 ft. (while unencumbered)", speed: 10 },
  { id: "constitution", label: "Constitution saving throws", save: "con" },
  ...ELEMENTS.map(type => ({ label: `${capitalized(type)} resistance`, id: type, resistance: type })),
  NOT_CARRIED,
] };
/** AU p19-20: the benefits beside the Constitution saving throws every carrier has. */
const AU_BENEFITS: SavedAlternative[] = [
  { id: "darkvision", label: "Darkvision 60 ft., or 60 ft. more", sense: { sense: "darkvision", mode: "add", distance: 60 } },
  { id: "speed", label: "Speed +10 ft.", speed: 10 },
  ...[...ELEMENTS.slice(0, 4), "poison", "thunder"].map(type => ({ id: type, label: `${capitalized(type)} resistance`, resistance: type })),
];
const TREMORSENSE: Omit<NonNullable<PcCatalogMetadata["senseEffects"]>[number], "grantId" | "branch"> = { sense: "tremorsense", mode: "absolute", distance: 30 };
const POTENT_BENEFITS: SavedAlternative[] = [
  { id: "mighty-build", label: "Mighty Build", level: 10 },
  { id: "tremorsense", label: "Tremorsense 30 ft.", sense: TREMORSENSE, level: 10 },
];
const AU_STONE: SavedQuestion[] = [
  { id: "stone-benefit", label: "Choose your stone's benefit (can change when you cast a Transmutation spell with a spell slot)", alternatives: [
    ...[...AU_BENEFITS, ...POTENT_BENEFITS].map(benefit => ({ ...benefit, save: "con" as const })),
    { id: "constitution", label: "Constitution saving throws only", level: 10, save: "con" },
    NOT_CARRIED,
  ] },
  // Potent Stone at 10: a second benefit with two new options. Only Resistance twice, of two types (`except`).
  { id: "stone-second-benefit", label: "Potent Stone: choose a second benefit", level: 10, except: "stone-benefit", unless: { groupId: "stone-benefit", alternativeId: "not-carried" }, alternatives: [
    ...AU_BENEFITS,
    ...POTENT_BENEFITS,
    { id: "none", label: "No second benefit" },
  ] },
];

/**
 * A resistance a later feature prints for the answer a subclass's spell package holds: XPHB p. 85 (Nature's Ward, by
 * land) and TCE p. 73 (Elemental Gift, by genie kind). It sits on the subclass, whose one saved answer it follows.
 */
export const PACKAGE_RESISTANCES: Readonly<Record<string, { level: number; byPackage: Readonly<Record<string, string>> }>> = {
  ...Object.fromEntries(["subclass:land|druid|xphb|xphb", "subclass:land|druid|wow|wow"].map(key => [key, {
    level: 10, byPackage: { "arid-land": "fire", "polar-land": "cold", "temperate-land": "lightning", "tropical-land": "poison" },
  }])),
  ...Object.fromEntries(["subclass:genie|warlock|phb|tce", "subclass:genie|warlock|xphb|tce"].map(key => [key, {
    level: 6, byPackage: { dao: "bludgeoning", djinni: "thunder", efreeti: "fire", marid: "cold" },
  }])),
};

export const FEATURE_BENEFITS: Readonly<Record<string, FeatureBenefit>> = {
  // ─── Chosen benefits (C6c-4) ───────────────────────────────────────────────
  // DSotDQ p34: the phase gives nothing the sheet calculates here; Lunar Empowerment at 14 follows this answer.
  "subclassFeature:lunar embodiment|sorcerer|phb|lunar|dsotdq|1|dsotdq": ask("lunar-phase", LUNAR_PHASE, ["Full Moon", "New Moon", "Crescent Moon"]),
  // DSotDQ p35: Full Moon's light and advantage and New Moon's Stealth advantage stay text.
  "subclassFeature:lunar empowerment|sorcerer|phb|lunar|dsotdq|14|dsotdq": ask("lunar-phase", LUNAR_PHASE,
    ["Full Moon", "New Moon", { label: "Crescent Moon", resistance: ["necrotic", "radiant"] }]),
  // XPHB p162: any type but Force.
  "subclassFeature:fiendish resilience|warlock|xphb|fiend|xphb|10|xphb": resistanceChoice(DAMAGE_TYPES.slice(0, -1).sort()),
  // PHB p109: magical and silvered weapons ignore it.
  "subclassFeature:fiendish resilience|warlock|phb|fiend|phb|10|phb": resistanceChoice([...DAMAGE_TYPES].sort(), "Not against magical or silvered weapons"),
  // UA p1 (psionics), Strength of Mind.
  "classFeature:strength of mind|mystic|uathemysticclass|4|uathemysticclass": ask("strength-of-mind", `Choose a saving throw instead of Wisdom (${SHORT_OR_LONG_REST})`, [
    ...(["str", "dex", "con", "cha"] as const).map(to => ({ label: ALL_SAVES.find(([ability]) => ability === to)![1], saveSwap: { from: "wis" as const, to } })),
    { id: "none", label: "No swap" },
  ]),
  "subclassFeature:transmuter's stone|wizard|phb|transmutation|phb|6|phb": { saved: [PHB_STONE] },
  "subclassFeature:transmuter's stone|wizard|xphb|transmuter|au|3|au": { saved: AU_STONE },

  // Artificer subclass training at 3. EFA and RHW name XPHB tools, TCE names PHB ones; heavy armor is 02's (CURATED_TRAINING).
  "subclassFeature:tools of the trade|artificer|efa|alchemist|efa|3|efa": artisanTools(tool("Alchemist's Supplies", "XPHB"), tool("Herbalism Kit", "XPHB")),
  "subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa": artisanTools(tool("Smith's Tools", "XPHB")),
  "subclassFeature:tools of the trade|artificer|efa|artillerist|efa|3|efa": { ...artisanTools(WOODCARVER), fixed: [...MARTIAL_RANGED, WOODCARVER] },
  "subclassFeature:tools of the trade|artificer|efa|battle smith|efa|3|efa": artisanTools(tool("Smith's Tools", "XPHB")),
  "subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa": { fixed: [MARTIAL], weaponRules: ["magicIntelligence"] },
  "subclassFeature:tools of the trade|artificer|efa|cartographer|efa|3|efa": artisanTools(tool("Calligrapher's Supplies", "XPHB"), tool("Cartographer's Tools", "XPHB")),
  "subclassFeature:reanimator's skill set|artificer|efa|reanimator|rhw|3|rhw": artisanTools(tool("Alchemist's Supplies", "XPHB")),
  "subclassFeature:tool proficiency|artificer|tce|alchemist|tce|3|tce": artisanTools(tool("Alchemist's Supplies", "PHB")),
  "subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce": artisanTools(tool("Smith's Tools", "PHB")),
  "subclassFeature:tool proficiency|artificer|tce|artillerist|tce|3|tce": artisanTools(tool("Woodcarver's Tools", "PHB")),
  "subclassFeature:battle ready|artificer|tce|battle smith|tce|3|tce": { fixed: [MARTIAL], weaponRules: ["magicIntelligence"] },
  "subclassFeature:tool proficiency|artificer|tce|battle smith|tce|3|tce": artisanTools(tool("Smith's Tools", "PHB")),

  // XPHB adds a skill from the Fighter's level-1 list; PHB gives the tool alone.
  "subclassFeature:student of war|fighter|xphb|battle master|xphb|3|xphb": {
    picks: [TOOL_PICK, { key: "skill-1", label: "Choose a Fighter skill", from: [{ skills: FIGHTER_SKILLS }] }],
  },
  "subclassFeature:student of war|fighter|phb|battle master|phb|3|phb": { picks: [TOOL_PICK] },
  "subclassFeature:implements of mercy|monk|phb|mercy|tce|3|tce": {
    fixed: [fixed("skill", "Insight"), fixed("skill", "Medicine"), tool("Herbalism Kit", "PHB")],
  },
  "subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb": {
    fixed: [fixed("skill", "Insight"), fixed("skill", "Medicine"), tool("Herbalism Kit", "XPHB")],
  },
  // Valor only: the UA Mystic's Soul Knife feature of the same name is not this record.
  "subclassFeature:martial training|bard|xphb|valor|xphb|3|xphb": {
    fixed: [MARTIAL, fixed("armor", "Medium"), fixed("armor", "Shield")],
  },

  // Saving throws. A held primary save asks for another one, never a second rank.
  "classFeature:disciplined survivor|monk|xphb|14|xphb": ALL_SAVING_THROWS,
  "classFeature:diamond soul|monk|phb|14|phb": ALL_SAVING_THROWS,
  "classFeature:slippery mind|rogue|xphb|15|xphb": { fixed: [save("wis", "Wisdom"), save("cha", "Charisma")] },
  "classFeature:slippery mind|rogue|phb|15|phb": { fixed: [save("wis", "Wisdom")] },
  "subclassFeature:iron mind|ranger|phb|gloom stalker|xge|7|xge": WISDOM_OR,
  "subclassFeature:iron mind|ranger|xphb|gloom stalker|xphb|7|xphb": WISDOM_OR,
  "subclassFeature:elegant courtier|fighter|phb|samurai|xge|7|xge": WISDOM_OR,
  "subclassFeature:unfettered mind|cleric|xphb|knowledge|frhof|6|frhof": {
    fixed: [save("int", "Intelligence")],
    instead: [{ grantId: "save-int", key: "save-instead", label: "A saving throw instead of Intelligence", from: [{ saves: ["str", "dex", "con", "wis", "cha"] }] }],
  },

  // Passive psychic resistance. The conditional clauses (ending a condition, spending a die) stay text.
  "subclassFeature:guarded mind|fighter|xphb|psi warrior|xphb|10|xphb": PSYCHIC,
  "subclassFeature:guarded mind|fighter|phb|psi warrior|tce|10|tce": PSYCHIC,
  "subclassFeature:psychic defenses|sorcerer|xphb|aberrant|xphb|6|xphb": PSYCHIC,
  "subclassFeature:psychic defenses|sorcerer|phb|aberrant mind|tce|6|tce": PSYCHIC,
  "subclassFeature:thought shield|warlock|xphb|great old one|xphb|10|xphb": PSYCHIC,
  "subclassFeature:thought shield|warlock|phb|great old one|phb|10|phb": PSYCHIC,

  // Attunement limits. PHB Thief's Use Magic Device grants none.
  "classFeature:magic item adept|artificer|efa|10|efa": { attunementLimit: 4 },
  "classFeature:advanced artifice|artificer|efa|14|efa": { attunementLimit: 5 },
  "classFeature:magic item master|artificer|efa|18|efa": { attunementLimit: 6 },
  "classFeature:magic item adept|artificer|tce|10|tce": { attunementLimit: 4 },
  "classFeature:magic item savant|artificer|tce|14|tce": { attunementLimit: 5 },
  "classFeature:magic item master|artificer|tce|18|tce": { attunementLimit: 6 },
  "subclassFeature:use magic device|rogue|xphb|thief|xphb|13|xphb": { attunementLimit: 4 },

  // ─── Fixed training a feature prints (C7b) ─────────────────────────────────
  // Cleric domains. None of these printings gives a substitute for training already held.
  "subclassFeature:bonus proficiency|cleric|phb|death|dmg|1|dmg": grant(MARTIAL),
  "subclassFeature:bonus proficiency|cleric|phb|life|phb|1|phb": grant(HEAVY),
  "subclassFeature:bonus proficiency|cleric|phb|nature|phb|1|phb": grant(HEAVY),
  "subclassFeature:bonus proficiencies|cleric|phb|tempest|phb|1|phb": grant(MARTIAL, HEAVY),
  "subclassFeature:bonus proficiencies|cleric|phb|war|phb|1|phb": grant(MARTIAL, HEAVY),
  "subclassFeature:bonus proficiency|cleric|phb|solidarity (psa)|psa|1|psa": grant(HEAVY),
  "subclassFeature:bonus proficiency|cleric|phb|strength (psa)|psa|1|psa": grant(HEAVY),
  "subclassFeature:bonus proficiencies|cleric|phb|zeal (psa)|psa|1|psa": grant(MARTIAL, HEAVY),
  "subclassFeature:arcane initiate|cleric|phb|arcana|scag|1|scag": grant(skill("Arcana")),
  "subclassFeature:bonus proficiencies|cleric|phb|order|tce|1|tce": { fixed: [HEAVY], picks: [skillPick(["intimidation", "persuasion"])] },
  "subclassFeature:implement of peace|cleric|phb|peace|tce|1|tce": { picks: [skillPick(["insight", "performance", "persuasion"])] },
  "subclassFeature:bonus proficiencies|cleric|phb|twilight|tce|1|tce": grant(MARTIAL, HEAVY),
  "subclassFeature:bonus proficiency|cleric|phb|forge|xge|1|xge": grant(HEAVY, tool("Smith's Tools", "PHB")),
  "subclassFeature:student of arcana|cleric|xphb|arcana|au|3|au": { picks: [skillPick(["arcana", ...CLERIC_SKILLS])] },

  "subclassFeature:giant power|barbarian|phb|giant|bgg|3|bgg": {
    fixed: [language("Giant")], instead: [{ grantId: "language-giant", key: "language-instead", label: "A language instead of Giant", from: ["anyLanguage"] }],
  },
  "subclassFeature:primal lore|bard|xphb|moon|frhof|3|frhof": {
    fixed: [language("Druidic")], picks: [skillPick(["animal handling", "insight", "medicine", "nature", "perception", "survival"])],
  },
  "subclassFeature:channeler|bard|xphb|spirits|rhw|3|rhw": grant(tool("Playing Cards", "XPHB")),
  "subclassFeature:bonus proficiencies|bard|phb|swords|xge|3|xge": grant(MEDIUM, fixed("weapon", "Scimitar")),
  "subclassFeature:bonus proficiencies|bard|phb|valor|phb|3|phb": grant(MEDIUM, SHIELD, MARTIAL),

  "classFeature:druidic|druid|xphb|1|xphb": grant(language("Druidic")),
  "classFeature:druidic|druid|phb|1|phb": grant(language("Druidic")),
  "subclassFeature:speech of the woods|druid|phb|shepherd|xge|2|xge": grant(language("Sylvan")),

  "subclassFeature:bonus proficiencies|fighter|phb|rune knight|tce|3|tce": grant(tool("Smith's Tools", "PHB"), language("Giant")),
  "subclassFeature:bonus proficiency|fighter|phb|cavalier|xge|3|xge": skillOrLanguage("animal handling", "history", "insight", "performance", "persuasion"),
  "subclassFeature:bonus proficiency|fighter|phb|samurai|xge|3|xge": skillOrLanguage("history", "insight", "performance", "persuasion"),
  "subclassFeature:arcane archer lore|fighter|xphb|arcane archer|au|3|au": {
    fixed: [skill("Arcana"), skill("Nature")],
    instead: (["Arcana", "Nature"] as const).map((name, index) => ({
      grantId: `skill-${name.toLowerCase()}`, key: `skill-instead-${index + 1}`, label: `A Fighter skill instead of ${name}`, from: [{ skills: FIGHTER_SKILLS }],
    })),
  },
  "subclassFeature:arcane archer lore|fighter|phb|arcane archer|xge|3|xge": { picks: [skillPick(["arcana", "nature"])] },
  // The record's own skill pick stays with the text reader.
  "subclassFeature:knightly envoy|fighter|xphb|banneret|frhof|3|frhof": { picks: [ONE_LANGUAGE] },

  "subclassFeature:draconic disciple|monk|phb|ascendant dragon|ftd|3|ftd": DRACONIC_OR_ANOTHER,
  "subclassFeature:bonus proficiencies|monk|phb|drunken master|xge|3|xge": grant(skill("Performance"), tool("Brewer's Supplies", "PHB")),
  "subclassFeature:bonus proficiencies|monk|xphb|mystic brews|wow|3|wow": {
    fixed: [skill("Performance"), tool("Brewer's Supplies", "XPHB")],
    instead: [{ grantId: "skill-performance", key: "skill-instead", label: "A Monk skill instead of Performance", from: [{ skills: MONK_SKILLS }] }],
  },

  "subclassFeature:armor training|mystic|uathemysticclass|avatar|uathemysticclass|1|uathemysticclass": grant(MEDIUM, SHIELD),
  "subclassFeature:martial training|mystic|uathemysticclass|soul knife|uathemysticclass|1|uathemysticclass": grant(MEDIUM, MARTIAL),

  // The XPHB record also serves the WoW Hunter, whose class table prints the same two languages.
  "classFeature:deft explorer|ranger|xphb|2|xphb": { picks: [TWO_LANGUAGES] },
  "classFeature:deft explorer|ranger|phb|1|tce": { picks: [TWO_LANGUAGES] },
  "classFeature:deft explorer|demon hunter|wow|2|wow": { picks: [{ ...TWO_LANGUAGES, from: ["anyLanguage", { languages: WOW_LANGUAGES }], edition: "2024" }] },
  "subclassFeature:draconic gift|ranger|phb|drakewarden|ftd|3|ftd": DRACONIC_OR_ANOTHER,
  "subclassFeature:otherworldly glamour|ranger|xphb|fey wanderer|xphb|3|xphb": { picks: [skillPick(["deception", "performance", "persuasion"])] },

  "classFeature:thieves' cant|rogue|xphb|1|xphb": { fixed: [language("Thieves' Cant")], picks: [ONE_LANGUAGE] },
  "classFeature:thieves' cant|rogue|phb|1|phb": grant(language("Thieves' Cant")),
  "subclassFeature:master of intrigue|rogue|phb|mastermind|xge|3|xge": {
    fixed: [tool("Disguise Kit", "PHB"), tool("Forgery Kit", "PHB")],
    picks: [pick("tool-1", "Choose 1 gaming set", ["anyGamingSet"]), TWO_LANGUAGES],
  },
  "subclassFeature:assassin's tools|rogue|xphb|assassin|xphb|3|xphb": grant(tool("Disguise Kit", "XPHB"), tool("Poisoner's Kit", "XPHB")),
  "subclassFeature:bonus proficiencies|rogue|phb|assassin|phb|3|phb": grant(tool("Disguise Kit", "PHB"), tool("Poisoner's Kit", "PHB")),

  // Sidekicks. Weapons and tools are printed for a humanoid or a creature with a weapon in its stat block, which a
  // sheet cannot tell: they are given, and a player removes them for another creature.
  [`${SIDEKICK}|expert sidekick|tce|1|tce`]: {
    fixed: [LIGHT, SIMPLE],
    picks: [savePick(["dex", "int", "cha"]), pick("skill-1", "Choose 5 skills", ["anySkill"], 5), pick("tool-1", "Choose 2 tools", ["anyTool"], 2)],
  },
  [`${SIDEKICK}|spellcaster sidekick|tce|1|tce`]: {
    fixed: [LIGHT, SIMPLE],
    picks: [savePick(["wis", "int", "cha"]), skillPick(["arcana", "history", "insight", "investigation", "medicine", "performance", "persuasion", "religion"], 2)],
  },
  [`${SIDEKICK}|warrior sidekick|tce|1|tce`]: {
    fixed: [LIGHT, MEDIUM, HEAVY, SHIELD, SIMPLE, MARTIAL],
    picks: [savePick(["str", "dex", "con"]), skillPick(["acrobatics", "animal handling", "athletics", "intimidation", "nature", "perception", "survival"], 2)],
  },
  // TCE p144: the role is asked on the class, whose casting ability and spell lists follow it.
  "class:spellcaster sidekick|tce": ask("sidekick-role", "Choose the Spellcaster's role", [
    role("Mage", "int", "Wizard"), role("Healer", "wis", "Cleric", "Druid"), role("Prodigy", "cha", "Bard", "Warlock"),
  ]),
  "classFeature:empowered spells|spellcaster sidekick|tce|14|tce": ask("empowered-school", "Choose one school of magic", SCHOOLS),
  "classFeature:martial role|warrior sidekick|tce|1|tce": {
    ...ask("martial-role", "Choose the warrior's martial role", [{ label: "Attacker", effect: true }, "Defender"]),
    attackBonus: { amount: 2, branch: { groupId: "martial-role", alternativeId: "attacker" } },
  },
  "classFeature:sharp mind|expert sidekick|tce|18|tce": { picks: [savePick(["int", "wis", "cha"], true)] },

  "subclassFeature:dragon ancestor|sorcerer|phb|draconic|phb|1|phb": {
    ...grant(language("Draconic")),
    // PHB p102, the Draconic Ancestry table. Elemental Affinity at 6 uses the damage type of this answer.
    saved: [{ id: "dragon-ancestor", label: "Choose a dragon type", alternatives: ["Black (acid)", "Blue (lightning)", "Brass (fire)", "Bronze (lightning)", "Copper (acid)",
      "Gold (fire)", "Green (poison)", "Red (fire)", "Silver (cold)", "White (cold)"] }],
  },
  // XPHB p148.
  "subclassFeature:elemental affinity|sorcerer|xphb|draconic|xphb|6|xphb": {
    picks: [pick("resistance-1", "Choose a damage type to resist", [{ resistances: ["acid", "cold", "fire", "lightning", "poison"] }])],
  },
  "subclassFeature:wind speaker|sorcerer|phb|storm|xge|1|xge": grant(language("Primordial")),
  // XGE p55: the same text gives one weapon Charisma for attack and damage.
  "subclassFeature:hex warrior|warlock|phb|hexblade|xge|1|xge": { ...grant(MEDIUM, SHIELD, MARTIAL), weaponRules: ["hexWarrior"] },
  // The record's own skill pick stays with the text reader.
  "subclassFeature:training in war and song|wizard|xphb|bladesinger|frhof|3|frhof": { fixed: BLADESINGER_WEAPONS },
  "subclassFeature:training in war and song (bladesinging)|wizard|phb|bladesinging|tce|2|tce": {
    fixed: [LIGHT, skill("Performance")], picks: [pick("weapon-1", "Choose a one-handed melee weapon", [{ weapons: ONE_HANDED_MELEE }])],
  },

  // ─── Choices the book states only in its text (a branch answer, a pick or a saved name) ─────
  "subclassFeature:divine fury|barbarian|phb|zealot|xge|3|xge": ask("divine-fury", "Choose the damage type of your divine fury", ["Necrotic", "Radiant"]),
  "subclassFeature:bestial soul|barbarian|phb|beast|tce|6|tce": ask("bestial-soul", "Choose a benefit (can change after a Short or Long Rest)", [
    { label: "Swimming speed", walking: "swim" }, { label: "Climbing speed", walking: "climb" }, "Extended jump",
  ]),
  "subclassFeature:aspect of the wilds|barbarian|xphb|wild heart|xphb|6|xphb": ask("aspect-of-the-wilds", "Choose an aspect (can change after a Long Rest)", [
    // Added to a Darkvision held, and its own 60 feet without one.
    { label: "Owl", sense: sense("darkvision", 60, "add") }, { label: "Panther", walking: "climb" }, { label: "Salmon", walking: "swim" },
  ]),
  "subclassFeature:aura of elemental shielding|paladin|xphb|noble genies|frhof|7|frhof":
    ask("elemental-shielding", "Choose a damage type (can change at the start of each of your turns)", resisting(ELEMENTS, AURA)),
  "optionalFeature:resistant armor|tce": ask("resistant-armor", "Choose a damage type when you infuse the armor", resisting(
    ["acid", "cold", "fire", "force", "lightning", "necrotic", "poison", "psychic", "radiant", "thunder"], "While wearing the infused armor and attuned to it")),
  "feat:planar wanderer|sato": {
    picks: [pick("resistance-1", "Choose a damage type to resist (can change after a Long Rest)", [{ resistances: ["acid", "cold", "fire"] }])],
  },
  "feat:zhentarim tactics|frhof": {
    picks: [{ ...pick("expertise-1", "Choose a skill for Expertise (can change after a Long Rest)", ["anySkill"]), expertise: true }],
  },
  "subclassFeature:whispers of the dead|rogue|phb|phantom|tce|3|tce": WHISPERS,
  "subclassFeature:whispers of the dead|rogue|xphb|phantom|rhw|3|rhw": WHISPERS,
  // Keep the original labels and their saved answer IDs when linking the subclass's cantrips.
  "subclassFeature:dread allegiance|rogue|xphb|scion of the three|frhof|3|frhof": ask("dread-allegiance", "Choose one of the Dead Three (can change after a Long Rest)", [
    { label: "Bane (Minor Illusion)", resistance: "psychic", cantrip: { name: "Minor Illusion", source: "XPHB", ability: "int" } },
    { label: "Bhaal (Blade Ward)", resistance: "poison", cantrip: { name: "Blade Ward", source: "XPHB", ability: "int" } },
    { label: "Myrkul (Chill Touch)", resistance: "necrotic", cantrip: { name: "Chill Touch", source: "XPHB", ability: "int" } },
  ]),
  // The WoW Hunter's subclasses refer to these XPHB records.
  "subclassFeature:hunter's prey|ranger|xphb|hunter|xphb|3|xphb":
    ask("hunters-prey", "Choose an option (can change after a Short or Long Rest)", ["Colossus Slayer", "Horde Breaker"]),
  "subclassFeature:defensive tactics|ranger|xphb|hunter|xphb|7|xphb":
    ask("defensive-tactics", "Choose an option (can change after a Short or Long Rest)", ["Escape the Horde", "Multiattack Defense"]),
  "subclassFeature:primal companion|ranger|xphb|beast master|xphb|3|xphb": COMPANION,
  "subclassFeature:primal companion|ranger|phb|beast master|phb|3|tce": COMPANION,
  // Each benefit holds only near the beast, so it stays text.
  // WoW p. 35: the beast casts its specialization's spell once per Long Rest.
  "classFeature:pet specialization|ranger|xphb|6|wow": {
    ...ask("pet-specialization", "Choose your beast's specialization (changes with the beast)", ["Cunning", "Ferocity", "Tenacity"]),
    uses: ([["cunning", "Freedom of Movement"], ["ferocity", "Haste"], ["tenacity", "Stoneskin"]] as const).map(([alternativeId, spell]) => ({
      key: `beast-${alternativeId}`, label: `Beast's ${spell}`, capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }],
      branch: { groupId: "pet-specialization", alternativeId },
    })),
  },
  "feat:elemental adept|xphb": ELEMENTAL_ADEPT,
  "feat:elemental adept|phb": ELEMENTAL_ADEPT,
  "classFeature:favored enemy|ranger|phb|1|phb": { saved: [FAVORED_ENEMY], picks: [ENEMY_LANGUAGE] },
  "classFeature:natural explorer|ranger|phb|1|phb": { saved: [FAVORED_TERRAIN] },
  "classFeature:favored enemy and natural explorer improvements|ranger|phb|6|phb": { saved: [FAVORED_TERRAIN, FAVORED_ENEMY], picks: [ENEMY_LANGUAGE] },
  "classFeature:natural explorer improvement|ranger|phb|10|phb": { saved: [FAVORED_TERRAIN] },
  "classFeature:favored enemy improvement|ranger|phb|14|phb": { saved: [FAVORED_ENEMY], picks: [ENEMY_LANGUAGE] },
  "subclassFeature:genie's vessel|warlock|phb|genie|tce|1|tce": ask("genies-vessel", "Choose your vessel's form", [
    "Oil lamp", "Urn", "Ring with a compartment", "Stoppered bottle", "Hollow statuette", "Ornate lantern", { label: "Another object", typed: "Name the Tiny object." },
  ]),
  "subclassFeature:vestige companion|warlock|xphb|vestige|au|3|au":
    ask("vestige-companion", "Choose the vestige's form (can change after a Long Rest)", ["Celestial", "Fiend", "Undead"]),

  "species:dwarf (kaladesh)|psk": { expertisePicks: ["tool-1-anyArtisansTool"] },
  "lineage:keldon|human|phb|psd": grant(save("str", "Strength")),

  // ─── Permanent defenses and senses a feature prints (C7f) ──────────────────
  "subclassFeature:chemical mastery|artificer|efa|alchemist|efa|15|efa": traits(resist("acid", "poison"), unaffected("poisoned")),
  "subclassFeature:chemical mastery|artificer|tce|alchemist|tce|15|tce": traits(resist("acid", "poison"), unaffected("poisoned")),
  "subclassFeature:avatar of battle|cleric|phb|war|phb|17|phb": traits(defenses("resistances", PHYSICAL, NONMAGICAL)),
  "subclassFeature:avatar of battle|cleric|phb|strength (psa)|psa|17|psa": traits(defenses("resistances", PHYSICAL, NONMAGICAL)),
  "subclassFeature:avatar of battle|cleric|xphb|war|xphb|17|xphb": traits(resist(...PHYSICAL)),
  "subclassFeature:eyes of night|cleric|phb|twilight|tce|1|tce": senses(sense("darkvision", 300)),
  "subclassFeature:soul of the forge|cleric|phb|forge|xge|6|xge": traits(resist("fire")),
  "subclassFeature:saint of forge and fire|cleric|phb|forge|xge|17|xge":
    traits(immune("fire"), defenses("resistances", PHYSICAL, "From nonmagical attacks, while wearing heavy armor")),
  "subclassFeature:aura of deathly endurance|death knight|wow|ebon blade|wow|7|wow": traits(defenses("resistances", ["cold", "necrotic", "psychic"], AURA)),
  "classFeature:improved spectral sight|demon hunter|wow|18|wow": senses(sense("truesight", 30)),
  "subclassFeature:spectral sight|demon hunter|wow|demon hunter|wow|3|wow": senses(sense("blindsight", 10)),
  "subclassFeature:nature's ward|druid|xphb|land|xphb|10|xphb": traits(unaffected("poisoned")),
  "subclassFeature:fungal body|druid|phb|spores|tce|14|tce": traits(unaffected("blinded", "deafened", "frightened", "poisoned")),
  "subclassFeature:nature's ward|druid|phb|land|phb|10|phb": POISON_AND_DISEASE,
  "subclassFeature:inspiring commander|fighter|xphb|banneret|frhof|18|frhof": traits(unaffected("charmed", "frightened")),
  "subclassFeature:ascendant aspect|monk|phb|ascendant dragon|ftd|17|ftd": senses(sense("blindsight", 10)),
  "subclassFeature:darkvision|monk|xphb|shadow|xphb|3|xphb": senses(sense("darkvision", 60, "add")),
  "classFeature:purity of body|monk|phb|10|phb": POISON_AND_DISEASE,
  "classFeature:psionic body|mystic|uathemysticclass|20|uathemysticclass":
    traits(resist(...PHYSICAL), immune("poison"), unaffected("poisoned", "disease")),
  // The WoW Death Knight refers to the XPHB aura, and the WoW Hunter to the XPHB Feral Senses.
  "classFeature:aura of courage|paladin|xphb|10|xphb": traits(defenses("conditionImmunities", ["frightened"], AURA)),
  "classFeature:aura of courage|paladin|phb|10|phb": traits(defenses("conditionImmunities", ["frightened"], CONSCIOUS)),
  "subclassFeature:supernatural resistance|paladin|phb|oathbreaker|dmg|15|dmg": traits(defenses("resistances", PHYSICAL, "From nonmagical weapons")),
  "subclassFeature:aura of devotion|paladin|phb|devotion|phb|7|phb": traits(defenses("conditionImmunities", ["charmed"], CONSCIOUS)),
  "subclassFeature:aura of devotion|paladin|xphb|devotion|xphb|7|xphb": traits(defenses("conditionImmunities", ["charmed"], AURA)),
  "subclassFeature:aura of warding|paladin|xphb|ancients|xphb|7|xphb": traits(defenses("resistances", ["necrotic", "psychic", "radiant"], AURA)),
  "classFeature:feral senses|ranger|xphb|18|xphb": senses(sense("blindsight", 30)),
  // XGE p41: 60 feet, or 30 more for darkvision from the race. The sheet cannot tell the race's from another, so it asks.
  "subclassFeature:umbral sight|ranger|phb|gloom stalker|xge|3|xge": ask("umbral-sight", "Umbral Sight: your darkvision", [
    { id: "new", label: "Darkvision 60 ft.", sense: sense("darkvision", 60) },
    { id: "race", label: "30 ft. more than your race's darkvision", sense: sense("darkvision", 30, "add") },
  ]),
  "subclassFeature:umbral sight|ranger|xphb|gloom stalker|xphb|3|xphb": senses(sense("darkvision", 60, "add")),
  "subclassFeature:frigid explorer|ranger|xphb|winter walker|frhof|3|frhof": traits(resist("cold")),
  "subclassFeature:ancient might|ranger|xphb|hollow warden|rhw|15|rhw": traits(unaffected("exhaustion")),
  "subclassFeature:power of shadow|sorcerer|xphb|shadow|rhw|3|rhw": senses(sense("darkvision", 120), sense("blindsight", 10)),
  "subclassFeature:eyes of the dark|sorcerer|phb|shadow|xge|1|xge": senses(sense("darkvision", 120)),
  "subclassFeature:heart of the storm|sorcerer|phb|storm|xge|6|xge": traits(resist("lightning", "thunder")),
  "subclassFeature:wind soul|sorcerer|phb|storm|xge|18|xge": { ...traits(immune("lightning", "thunder")), speeds: { fly: 60 } },
  "subclassFeature:fire in the veins|sorcerer|phb|pyromancer (psk)|psk|6|psk": traits(resist("fire")),
  "subclassFeature:fiery soul|sorcerer|phb|pyromancer (psk)|psk|18|psk": traits(immune("fire")),
  "subclassFeature:oceanic soul|warlock|phb|fathomless|tce|6|tce": traits(resist("cold")),
  "subclassFeature:radiant soul|warlock|phb|celestial|xge|6|xge": traits(resist("radiant")),
  "subclassFeature:radiant soul|warlock|xphb|celestial|xphb|6|xphb": traits(resist("radiant")),
  "subclassFeature:beguiling defenses|warlock|xphb|archfey|xphb|10|xphb": traits(unaffected("charmed")),
  "subclassFeature:beguiling defenses|warlock|phb|archfey|phb|10|phb": traits(unaffected("charmed")),
  // The immunity during Form of Dread lasts only while the form does.
  "subclassFeature:necrotic husk|warlock|xphb|undead|rhw|10|rhw": traits(resist("necrotic")),
  "subclassFeature:necrotic husk|warlock|phb|undead|vrgr|10|vrgr": traits(resist("necrotic")),
  "subclassFeature:necromancy spellbook|wizard|xphb|necromancer|au|3|au": traits(resist("necrotic")),
  "subclassFeature:inured to undeath|wizard|phb|necromancy|phb|10|phb": traits(resist("necrotic")),
  "species:grimlock|dmg": traits(unaffected("blinded")),

  // ─── Records a player picks: the Divine and Primal Order roles and the Storm Herald's environments ──
  // Their Wisdom bonus to two Intelligence skills stays text: a character has no bonus of that kind to hold it.
  "classFeature:thaumaturge|cleric|xphb|1|xphb": { extraCantrip: "Cleric" },
  "classFeature:magician|druid|xphb|1|xphb": { extraCantrip: "Druid" },
  "classFeature:warden|druid|xphb|1|xphb": grant(MARTIAL, MEDIUM),
  "subclassFeature:desert|barbarian|phb|storm herald|xge|6|xge": traits(resist("fire")),
  "subclassFeature:sea|barbarian|phb|storm herald|xge|6|xge": { ...traits(resist("lightning")), speeds: { swim: 30 } },
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|6|xge": traits(resist("cold")),

  // ─── Permanent speeds and bonuses to speed (C7e) ───────────────────────────────────────
  // The WoW Shaman refers to the XPHB Fast Movement, its Hunter and Demon Hunter to the XPHB Roving. A bonus for a turn,
  // a rage, a form or an armor model stays text.
  "classFeature:fast movement|barbarian|xphb|5|xphb": faster(10, "noHeavyArmor"),
  "classFeature:fast movement|barbarian|phb|5|phb": faster(10, "noHeavyArmor"),
  "classFeature:roving|ranger|xphb|6|xphb": { ...faster(10, "noHeavyArmor"), ...asWalking("climb", "swim") },
  "classFeature:deft explorer improvement|ranger|phb|6|tce": { ...faster(5), ...asWalking("climb", "swim") },
  "subclassFeature:aura of alacrity|paladin|phb|glory|tce|7|tce": faster(10),
  "subclassFeature:aura of alacrity|paladin|xphb|glory|xphb|7|xphb": faster(10),
  // XGE p47: "If you have a climbing or swimming speed, this increase applies to that speed as well."
  "subclassFeature:superior mobility|rogue|phb|scout|xge|9|xge": { speedBonus: { amount: 10, modes: ["walk", "climb", "swim"] } },
  "subclassFeature:aquatic affinity|druid|xphb|sea|xphb|6|xphb": asWalking("swim"),
  "subclassFeature:second-story work|rogue|xphb|thief|xphb|3|xphb": asWalking("climb"),
  "subclassFeature:gift of the sea|warlock|phb|fathomless|tce|1|tce": { speeds: { swim: 40 } },
  "optionalFeature:gift of the depths|xphb": asWalking("swim"),
  "optionalFeature:gift of the depths|xge": asWalking("swim"),
  "lineage:ixalan|goblin|psz|psx": { speeds: { climb: 25 } },
  "feat:athlete|xphb": asWalking("climb"),
  "feat:child of the sea|wow": asWalking("swim"),
  "feat:boon of speed|xphb": faster(30),
  "feat:mark of passage|efa": faster(5),
  "feat:mobile|phb": faster(10),
  "feat:speedy|xphb": faster(10),
  "feat:squat nimbleness|xge": faster(5),
  "feat:transmuted anatomy|au": faster(5),

  // ─── Rules for the attacks of equipped weapons (C7d) ─────────────────────────────────────
  // XPHB Martial Arts prints the Monk weapons and the conditions, and names Dexterous Attacks for the Dexterity: a character
  // can hold either record alone.
  "classFeature:martial arts|monk|xphb|1|xphb": { weaponRules: ["monk2024"], unarmedRules: ["monk2024"] },
  "classFeature:dexterous attacks|monk|xphb|1|xphb": { weaponRules: ["monk2024"] },
  "classFeature:martial arts|monk|phb|1|phb": { weaponRules: ["monk2014"], unarmedRules: ["monk2014"] },
  "feat:revenant blade|erlw": { weaponRules: ["revenantBlade"] },
  // Two printings of a style share a rule, so a character with both has it once.
  "feat:archery|xphb": { weaponRules: ["archery"] },
  "optionalFeature:archery|phb": { weaponRules: ["archery"] },
  "feat:dueling|xphb": { weaponRules: ["dueling"] },
  "optionalFeature:dueling|phb": { weaponRules: ["dueling"] },
  "feat:thrown weapon fighting|xphb": { weaponRules: ["thrownWeapon"] },
  "optionalFeature:thrown weapon fighting|tce": { weaponRules: ["thrownWeapon"] },
  "subclassFeature:aura of hate|paladin|phb|oathbreaker|dmg|7|dmg": { weaponRules: ["auraOfHate"] },
  // The marked pact weapon. XPHB p156: the necrotic, psychic or radiant damage type stays text. PHB p107 gives no Charisma.
  "optionalFeature:pact of the blade|xphb": { weaponRules: ["pactBlade"] },
  "optionalFeature:pact of the blade|phb": { weaponRules: ["pactBlade2014"] },
  // TCE p48: the chosen weapon counts as a Monk weapon.
  "classFeature:dedicated weapon|monk|phb|2|tce": { weaponRules: ["dedicatedWeapon"] },
  // XGE p57: the spellcasting focus and the bow and crossbow forms stay text.
  "optionalFeature:improved pact weapon|xge": { weaponRules: ["improvedPactWeapon"] },

  // ─── Infusions and runes that belong to one item (C6c-6) ──────────────────────────────────
  // TCE p20-23. Cover, charges, the ignored Loading property and the return to the hand stay text.
  "optionalFeature:enhanced defense|tce": infusion(["armor", "shield"], { bonus: { to: "armorClass", ...PLUS_TWO_FROM_TEN } }),
  "optionalFeature:enhanced weapon|tce": infusion(["weapon"], { bonus: { to: "weapon", ...PLUS_TWO_FROM_TEN } }),
  "optionalFeature:enhanced arcane focus|tce": infusion(["rodStaffWand"], { attunement: true, bonus: { to: "spellAttack", ...PLUS_TWO_FROM_TEN } }),
  "optionalFeature:repeating shot|tce": infusion(["ammunitionWeapon"], { attunement: true, bonus: { to: "weapon", amount: 1 } }),
  "optionalFeature:radiant weapon|tce": infusion(["weapon"], { attunement: true, bonus: { to: "weapon", amount: 1 } }),
  "optionalFeature:returning weapon|tce": infusion(["thrownWeapon"], { bonus: { to: "weapon", amount: 1 } }),
  "optionalFeature:repulsion shield|tce": infusion(["shield"], { attunement: true, bonus: { to: "armorClass", amount: 1 } }),
  "optionalFeature:arcane propulsion armor|tce": infusion(["armor"], {
    attunement: true, speed: 5,
    attack: { name: "Gauntlets", count: 1, sides: 8, type: "force", range: "20/60 ft.", properties: ["Thrown"], notes: "Only with a hand that holds nothing. A thrown gauntlet returns at once" },
  }),
  // TCE p44-45: "While wearing or carrying an object inscribed with this rune". The advantage and the invoked use stay text.
  "optionalFeature:fire rune|tce": { itemPick: { bond: "rune", items: ["object"], toolExpertise: true } },
  "optionalFeature:hill rune|tce": { itemPick: { bond: "rune", items: ["object"], resistances: ["poison"] } },

  // ─── Unarmed strikes and natural attacks (C7d) ───────────────────────────────────────────
  "classFeature:martial arts die|monk|xphb|1|xphb": unarmed("monk2024"),
  "subclassFeature:bardic damage|bard|xphb|dance|xphb|3|xphb": unarmed("bardicDamage"),
  "feat:unarmed fighting|xphb": unarmed("unarmedFighting"),
  "optionalFeature:unarmed fighting|tce": unarmed("unarmedFighting"),
  "feat:tavern brawler|xphb": unarmed("tavernBrawler"),
  "feat:tavern brawler|phb": unarmed("tavernBrawler"),
  "feat:dragon hide|xge": unarmed("claws4"),
  "subclassFeature:soul knife|mystic|uathemysticclass|soul knife|uathemysticclass|1|uathemysticclass": unarmed("psychicKnives"),
  "species:aarakocra|mpmm": unarmed("talons6"),
  "species:aarakocra|eepc": unarmed("talons4"),
  // "deal 1d4 slashing damage": the Strength every unarmed strike adds is not named.
  "species:aarakocra|dmg": unarmed("talons4"),
  "species:centaur|mpmm": unarmed("hooves6"),
  "species:centaur|ggr": unarmed("hooves4"),
  "species:centaur|mot": unarmed("hooves4"),
  "species:dhampir|rhw": unarmed("vampiricBiteDamage"),
  "species:dhampir|vrgr": { ...unarmed("vampiricBite"), saved: [ANCESTRAL_LEGACY] },
  "species:gnoll|dmg": unarmed("bite4"),
  "species:leonin|mot": unarmed("claws4"),
  "species:lizardfolk|mpmm": unarmed("bite6Slashing"),
  "species:lizardfolk|vgm": unarmed("bite6"),
  "species:lupin|rhw": unarmed("slashing"),
  "species:minotaur|mpmm": unarmed("horns6"),
  "species:minotaur|ggr": unarmed("horns6"),
  "species:minotaur|mot": unarmed("horns6"),
  "species:minotaur (amonkhet)|psa": unarmed("horns6Bludgeoning"),
  "species:naga|psa": unarmed("bite4", "constrict6"),
  "species:satyr|mpmm": unarmed("ram6"),
  "species:satyr|mot": unarmed("ram4"),
  "species:tabaxi|mpmm": unarmed("claws6"),
  "species:tabaxi|vgm": unarmed("claws4"),
  // The Tauren and each of its lineages print the same horns.
  // Its three lineages take the question from it.
  "species:tauren|wow": { ...unarmed("horns6"), saveAbility: saveAbility("your lineage's trait", "str", "con", "wis") },
  "lineage:tauren; highmountain lineage|tauren|wow|wow": unarmed("horns6"),
  "lineage:tauren; mulgore lineage|tauren|wow|wow": unarmed("horns6"),
  "lineage:tauren; taunka lineage|tauren|wow|wow": unarmed("horns6"),
  "species:tortle|mpmm": unarmed("claws6"),
  "species:tortle|ttp": unarmed("claws4"),

  // Species choices printed only in the text.
  "species:reborn|vrgr": { saved: [ANCESTRAL_LEGACY] },
  "species:simic hybrid|ggr": SIMIC,
  "species:kender|dsotdq": { saveAbility: saveAbility("Taunt", ...MENTAL) },
  // "Two tool proficiencies of your choice, selected from the Player's Handbook" (AAG p9), under the key its field asks.
  "species:autognome|aag": { picks: [{ ...pick("tool-1-any", "Choose tool proficiencies", ["anyHandbookTool"], 2), edition: "2014" }] },
  "species:eladrin|mpmm": { saved: [SEASON], picks: [trance(2)], saveAbility: saveAbility("Fey Step", ...MENTAL) },
  "lineage:eladrin|elf|phb|mtf": { saved: [SEASON] },
  "species:sea elf|mpmm": { picks: [trance(2)] },
  "species:shadar-kai|mpmm": { picks: [trance(2)] },
  "species:astral elf|aag": { picks: [pick("trance-skill-1", `Trance: choose a skill (${LONG_REST})`, ["anySkill"]), trance()] },
  // Its fields ask the two picks under these keys, the second as a tool alone.
  "species:githyanki|mpmm": { picks: [
    pick("skill-1", `Astral Knowledge: choose a skill (${LONG_REST})`, ["anySkill"]),
    { ...PHB_WEAPON_OR_TOOL, key: "tool-1-any", label: `Astral Knowledge: choose a weapon or tool (${LONG_REST})` },
  ] },
  "species:kalashtar|efa": { picks: [pick("skill-1", `Choose a skill (${LONG_REST})`, ["anySkill"])] },
  "species:khoravar|efa": { picks: [pick("skill-1", `Choose a skill or tool (${LONG_REST})`, ["anySkill", "anyTool"])] },

  // ─── Attacks per Attack action (C10c) ────────────────────────────────────────────────────
  // Only "you can attack twice when you take the Attack action", with any weapon. What depends on one weapon, form, target
  // or turn stays text. The WoW classes refer to the XPHB records of the class they copy.
  "classFeature:extra attack|barbarian|phb|5|phb": attacks([5, 2]),
  "classFeature:extra attack|barbarian|xphb|5|xphb": attacks([5, 2]),
  "classFeature:extra attack|monk|phb|5|phb": attacks([5, 2]),
  "classFeature:extra attack|monk|xphb|5|xphb": attacks([5, 2]),
  "classFeature:extra attack|paladin|phb|5|phb": attacks([5, 2]),
  "classFeature:extra attack|paladin|xphb|5|xphb": attacks([5, 2]),
  "classFeature:extra attack|ranger|phb|5|phb": attacks([5, 2]),
  "classFeature:extra attack|ranger|xphb|5|xphb": attacks([5, 2]),
  // The 2014 record prints the later steps itself, and has a record for each of them too.
  "classFeature:extra attack|fighter|phb|5|phb": attacks([5, 2], [11, 3], [20, 4]),
  "classFeature:extra attack (2)|fighter|phb|11|phb": attacks([11, 3]),
  "classFeature:extra attack (3)|fighter|phb|20|phb": attacks([20, 4]),
  "classFeature:extra attack|fighter|xphb|5|xphb": attacks([5, 2]),
  "classFeature:two extra attacks|fighter|xphb|11|xphb": attacks([11, 3]),
  "classFeature:three extra attacks|fighter|xphb|20|xphb": attacks([20, 4]),
  // TCE p146: both records print the same text.
  "classFeature:extra attack|warrior sidekick|tce|6|tce": attacks([6, 2], [15, 3]),
  "classFeature:extra attack improvement|warrior sidekick|tce|15|tce": attacks([15, 3]),
  // The plans and items an Artificer learns to make (C6c-5). EFA p8 and p16, TCE p22-23.
  "classFeature:replicate magic item|artificer|efa|2|efa": { saved: ITEM_PLANS },
  "subclassFeature:improved armorer|artificer|efa|armorer|efa|9|efa": { saved: [ARMOR_PLAN] },
  "optionalFeature:replicate magic item|tce": { saved: [REPLICATED_ITEM] },
  // EFA p15-16 and TCE p15: the armor model's weapon (`pcModelWeapons.ts`). Infiltrator armor is 5 feet faster.
  "subclassFeature:dreadnaught|artificer|efa|armorer|efa|3|efa": unarmed("forceDemolisher"),
  "subclassFeature:guardian|artificer|efa|armorer|efa|3|efa": unarmed("thunderPulse"),
  "subclassFeature:infiltrator|artificer|efa|armorer|efa|3|efa": { ...unarmed("lightningLauncher"), ...faster(5, "armor") },
  "subclassFeature:thunder gauntlets|artificer|tce|armorer|tce|3|tce": unarmed("thunderGauntlets"),
  "subclassFeature:lightning launcher|artificer|tce|armorer|tce|3|tce": unarmed("lightningLauncher2020"),
  "subclassFeature:powered steps|artificer|tce|armorer|tce|3|tce": faster(5, "armor"),
  "subclassFeature:extra attack|artificer|efa|armorer|efa|5|efa": attacks([5, 2]),
  "subclassFeature:extra attack|artificer|efa|battle smith|efa|5|efa": attacks([5, 2]),
  "subclassFeature:extra attack|artificer|tce|armorer|tce|5|tce": attacks([5, 2]),
  "subclassFeature:extra attack|artificer|tce|battle smith|tce|5|tce": attacks([5, 2]),
  "subclassFeature:extra attack|bard|phb|valor|phb|6|phb": attacks([6, 2]),
  "subclassFeature:extra attack|bard|phb|swords|xge|6|xge": attacks([6, 2]),
  "subclassFeature:extra attack|bard|xphb|valor|xphb|6|xphb": attacks([6, 2]),
  "subclassFeature:extra attack|wizard|phb|bladesinging|tce|6|tce": attacks([6, 2]),
  "subclassFeature:extra attack|wizard|xphb|bladesinger|frhof|6|frhof": attacks([6, 2]),
  "optionalFeature:thirsting blade|phb": { pactWeaponAttacks: 2 },
  "optionalFeature:thirsting blade|xphb": { pactWeaponAttacks: 2 },
  "optionalFeature:devouring blade|xphb": { pactWeaponAttacks: 3 },
};
