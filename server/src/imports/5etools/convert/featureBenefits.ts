import type { PcCatalogDefense, PcCatalogEdition, PcCatalogMetadata, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";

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
  | "anyArtisansTool" | "anyGamingSet" | "anyTool" | "anyLanguage" | "anySkill"
  | { skills: readonly string[] } | { saves: readonly PcAbility[] } | { languages: readonly string[] } | { resistances: readonly string[] };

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
   * An answer other rules text refers to, which gives nothing of its own (a dragon type). An alternative has to hold
   * something to be offered, so each repeats the record's fixed training, which the record gives whatever the answer.
   */
  saved?: { id: string; label: string; alternatives: readonly string[] };
  /** A permanent speed of its own, in feet. */
  speeds?: Readonly<Record<string, number>>;
  /** A permanent speed equal to the walking speed. */
  walking?: ReadonlyArray<"climb" | "swim">;
  /** A permanent bonus to speeds the character has. */
  speedBonus?: NonNullable<PcCatalogMetadata["speedBonus"]>;
  /** Rules for the attacks of equipped weapons. */
  weaponRules?: NonNullable<PcCatalogMetadata["weaponRules"]>;
  /** Unarmed strikes and natural attacks. */
  unarmedRules?: NonNullable<PcCatalogMetadata["unarmedRules"]>;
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
const faster = (amount: number, when?: "noHeavyArmor"): FeatureBenefit => ({ speedBonus: { amount, modes: ["walk"], ...(when ? { when } : {}) } });
const unarmed = (...unarmedRules: NonNullable<FeatureBenefit["unarmedRules"]>): FeatureBenefit => ({ unarmedRules });
const asWalking = (...walking: ("climb" | "swim")[]): FeatureBenefit => ({ walking });
const PHYSICAL = ["bludgeoning", "piercing", "slashing"];
const NONMAGICAL = "From nonmagical attacks";
const CONSCIOUS = "While conscious";
/** The 2024 Aura of Protection is inactive while its Paladin is Incapacitated. */
const AURA = "In your Aura of Protection, inactive while Incapacitated";
/** "Poison and disease": the damage type, the condition and disease. */
const POISON_AND_DISEASE = traits(immune("poison"), unaffected("poisoned", "disease"));

export const FEATURE_BENEFITS: Readonly<Record<string, FeatureBenefit>> = {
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
  "classFeature:sharp mind|expert sidekick|tce|18|tce": { picks: [savePick(["int", "wis", "cha"], true)] },

  "subclassFeature:dragon ancestor|sorcerer|phb|draconic|phb|1|phb": {
    ...grant(language("Draconic")),
    // PHB p102, the Draconic Ancestry table. Elemental Affinity at 6 uses the damage type of this answer.
    saved: { id: "dragon-ancestor", label: "Choose a dragon type", alternatives: ["Black (acid)", "Blue (lightning)", "Brass (fire)", "Bronze (lightning)", "Copper (acid)",
      "Gold (fire)", "Green (poison)", "Red (fire)", "Silver (cold)", "White (cold)"] },
  },
  // XPHB p148.
  "subclassFeature:elemental affinity|sorcerer|xphb|draconic|xphb|6|xphb": {
    picks: [pick("resistance-1", "Choose a damage type to resist", [{ resistances: ["acid", "cold", "fire", "lightning", "poison"] }])],
  },
  "subclassFeature:wind speaker|sorcerer|phb|storm|xge|1|xge": grant(language("Primordial")),
  "subclassFeature:hex warrior|warlock|phb|hexblade|xge|1|xge": grant(MEDIUM, SHIELD, MARTIAL),
  // The record's own skill pick stays with the text reader.
  "subclassFeature:training in war and song|wizard|xphb|bladesinger|frhof|3|frhof": { fixed: BLADESINGER_WEAPONS },
  // TCE's one-handed melee weapon of choice stays text: no list holds it.
  "subclassFeature:training in war and song (bladesinging)|wizard|phb|bladesinging|tce|2|tce": grant(LIGHT, skill("Performance")),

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
  "species:dhampir|vrgr": unarmed("vampiricBite"),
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
  "species:tauren|wow": unarmed("horns6"),
  "lineage:tauren; highmountain lineage|tauren|wow|wow": unarmed("horns6"),
  "lineage:tauren; mulgore lineage|tauren|wow|wow": unarmed("horns6"),
  "lineage:tauren; taunka lineage|tauren|wow|wow": unarmed("horns6"),
  "species:tortle|mpmm": unarmed("claws6"),
  "species:tortle|ttp": unarmed("claws4"),
};
