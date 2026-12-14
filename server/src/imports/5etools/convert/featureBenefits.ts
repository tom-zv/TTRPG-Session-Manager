import type { PcCatalogDefense, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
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

export interface FeatureBenefit {
  fixed?: readonly FixedTraining[];
  /** For each named fixed grant, one other value of the same destination when the character held it already. */
  instead?: ReadonlyArray<{ grantId: string; key: string; label: string; from: "anyArtisansTool" | readonly PcAbility[] }>;
  /** A pick of one artisan's tool, in the option's edition. */
  toolPick?: { key: string; label: string };
  /** A pick of one skill from a fixed list (a class's first-level list). */
  skillPick?: { key: string; label: string; from: readonly string[] };
  defenses?: ReadonlyArray<{ category: PcCatalogDefense; value: string }>;
  /** The number of items the character can attune to: a limit, never an addition. */
  attunementLimit?: number;
}

/** `<kind>-<value key>`, as a parent grant a child replaces is named (`weapon-martial`, `skill-insight`, `tool-smith-s-tools`). */
const fixed = (kind: "weapon" | "armor" | "skill" | "tool", label: string, source?: "XPHB" | "PHB"): FixedTraining =>
  ({ kind, value: label.toLowerCase(), label, ...(source ? { source } : {}), grantId: `${kind}-${pcTrainingKey(label)}` });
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
    label: `Another artisan's tool instead of ${entry.label}`, from: "anyArtisansTool",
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
const WISDOM_OR: FeatureBenefit = { fixed: [save("wis", "Wisdom")], instead: [{ grantId: "save-wis", key: "save-instead", label: "A saving throw instead of Wisdom", from: ["int", "cha"] }] };
const TOOL_PICK = { key: "tool-1", label: "Choose 1 artisan's tool" };
const WOODCARVER = tool("Woodcarver's Tools", "XPHB");

export const FEATURE_BENEFITS: Readonly<Record<string, FeatureBenefit>> = {
  // Artificer subclass training at 3. EFA and RHW name XPHB tools, TCE names PHB ones; heavy armor is 02's (CURATED_TRAINING).
  "subclassFeature:tools of the trade|artificer|efa|alchemist|efa|3|efa": artisanTools(tool("Alchemist's Supplies", "XPHB"), tool("Herbalism Kit", "XPHB")),
  "subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa": artisanTools(tool("Smith's Tools", "XPHB")),
  "subclassFeature:tools of the trade|artificer|efa|artillerist|efa|3|efa": { ...artisanTools(WOODCARVER), fixed: [...MARTIAL_RANGED, WOODCARVER] },
  "subclassFeature:tools of the trade|artificer|efa|battle smith|efa|3|efa": artisanTools(tool("Smith's Tools", "XPHB")),
  "subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa": { fixed: [MARTIAL] },
  "subclassFeature:tools of the trade|artificer|efa|cartographer|efa|3|efa": artisanTools(tool("Calligrapher's Supplies", "XPHB"), tool("Cartographer's Tools", "XPHB")),
  "subclassFeature:reanimator's skill set|artificer|efa|reanimator|rhw|3|rhw": artisanTools(tool("Alchemist's Supplies", "XPHB")),
  "subclassFeature:tool proficiency|artificer|tce|alchemist|tce|3|tce": artisanTools(tool("Alchemist's Supplies", "PHB")),
  "subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce": artisanTools(tool("Smith's Tools", "PHB")),
  "subclassFeature:tool proficiency|artificer|tce|artillerist|tce|3|tce": artisanTools(tool("Woodcarver's Tools", "PHB")),
  "subclassFeature:battle ready|artificer|tce|battle smith|tce|3|tce": { fixed: [MARTIAL] },
  "subclassFeature:tool proficiency|artificer|tce|battle smith|tce|3|tce": artisanTools(tool("Smith's Tools", "PHB")),

  // XPHB adds a skill from the Fighter's level-1 list; PHB gives the tool alone.
  "subclassFeature:student of war|fighter|xphb|battle master|xphb|3|xphb": {
    toolPick: TOOL_PICK, skillPick: { key: "skill-1", label: "Choose a Fighter skill", from: FIGHTER_SKILLS },
  },
  "subclassFeature:student of war|fighter|phb|battle master|phb|3|phb": { toolPick: TOOL_PICK },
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
    instead: [{ grantId: "save-int", key: "save-instead", label: "A saving throw instead of Intelligence", from: ["str", "dex", "con", "wis", "cha"] }],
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
};
