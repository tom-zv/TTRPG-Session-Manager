import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import type { UpstreamRecord } from "./copy.js";
import { STANDARD_LANGUAGES } from "./pcChoicePools.js";
import { asArray, isRecord } from "./primitives.js";

// ─── Records whose structured fields disagree with their printed text, by catalog key ─
// Each entry is one reviewed record of the pinned data: the printed text is the rule, and the field is rewritten to say
// it before the record is converted. A version does not inherit its base's correction, so each record is listed.

type Correction = (raw: UpstreamRecord) => UpstreamRecord;

const spellAbility = (ability: PcAbility): Correction => raw =>
  ({ ...raw, additionalSpells: asArray(raw.additionalSpells).map(group => isRecord(group) ? { ...group, ability } : group) });
const fields = (values: UpstreamRecord): Correction => raw => ({ ...raw, ...values });
const without = (field: string): Correction => raw => {
  const rest = { ...raw };
  delete rest[field];
  return rest;
};

/** MPMM p7: "Charisma is your spellcasting ability for it" (Light). The field offers three. */
const AASIMAR_LIGHT = spellAbility("cha");
/** PSK p21: Common and Elvish, and "one extra language of your choosing". */
const VAHADAR_LANGUAGES = fields({ languageProficiencies: [{ common: true, elvish: true, anyStandard: 1 }] });

/** BGG p18, the Rune Spells table, in the PHB printings the field names. */
const RUNE_SPELLS = ["fog cloud", "inflict wounds", "chromatic orb", "disguise self", "burning hands", "speak with animals", "armor of agathys",
  "goodberry", "longstrider", "command", "entangle", "sanctuary", "thunderwave"];
const RUNE = { choose: { from: RUNE_SPELLS, count: 1 } };

export const FIELD_CORRECTIONS: Readonly<Record<string, Correction>> = {
  // UA Mystic p8, Arcane Dabbler: "you learn three wizard spells of your choice and always have them prepared. The
  // spells must be of 1st through 3rd level." The record holds it as text only, and names no casting ability.
  "subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass":
    fields({ additionalSpells: [{ prepared: { _: [{ choose: "level=1;2;3|class=Wizard", count: 3 }] } }] }),
  // PSK p13: "proficiency with artisan's tools (quicksmith's tools)". The field asks for any artisan's tool.
  "feat:quicksmithing|psk": fields({ toolProficiencies: [{ "quicksmith's tools": true }] }),

  // PHB p170: "You are proficient with improvised weapons." No field says it.
  "feat:tavern brawler|phb": fields({ weaponProficiencies: [{ "improvised weapons": true }] }),

  "species:aasimar|mpmm": AASIMAR_LIGHT,
  "lineage:aasimar; necrotic shroud|aasimar|mpmm|mpmm": AASIMAR_LIGHT,
  "lineage:aasimar; radiant consumption|aasimar|mpmm|mpmm": AASIMAR_LIGHT,
  "lineage:aasimar; radiant soul|aasimar|mpmm|mpmm": AASIMAR_LIGHT,

  // LFL: only Shadowmoor Kithkin has Darkvision. The species and Lorwyn print none.
  "species:kithkin|lfl": without("darkvision"),
  "lineage:kithkin; lorwyn|kithkin|lfl|lfl": without("darkvision"),

  // XPHB p197: a Tiefling's Darkvision is 60 feet, whatever the legacy.
  "lineage:tiefling; abyssal legacy|tiefling|xphb|xphb": fields({ darkvision: 60 }),

  // PSX p16: the Ixalan goblin's Grit prints fire and psychic resistance. The field's null cleared the species' own.
  "lineage:ixalan|goblin|psz|psx": fields({ resist: ["fire", "psychic"] }),

  "lineage:vahadar|elf (kaladesh)|psk|psk": VAHADAR_LANGUAGES,
  // MTF p96: Common and Gith, and Decadent Mastery's "one language of your choice" beside its skill or tool. The list
  // is named because MTF, a 2014 book, is in no edition's source list and `anyStandard` would read the 2024 one.
  "lineage:githyanki|gith|mtf|mtf": fields({ languageProficiencies: [
    { common: true, other: true, choose: { from: STANDARD_LANGUAGES["2014"].map(name => name.toLowerCase()) } },
  ] }),
  // ERLW p41: the mark's Languages trait replaces the half-orc's: Common and Goblin, no Orc.
  "lineage:variant; mark of finding|half-orc|phb|erlw": raw => ({
    ...raw, languageProficiencies: [{ common: true, goblin: true }],
    overwrite: { ...(isRecord(raw.overwrite) ? raw.overwrite : {}), languageProficiencies: true },
  }),
  // ERLW p40: "Wisdom is your spellcasting ability for these spells".
  "lineage:variant; mark of detection|half-elf|phb|erlw": spellAbility("wis"),
  // PSX p12: the blue creed's cantrip uses Intelligence.
  "lineage:ixalan; blue|merfolk|psz|psx": spellAbility("int"),

  // XPHB p99, TCE p42: Telekinetic Master casts the subclass's Telekinesis with Intelligence.
  "subclass:psi warrior|fighter|xphb|xphb": spellAbility("int"),
  "subclass:psi warrior|fighter|phb|tce": spellAbility("int"),
  "subclass:psi warrior|fighter|xphb|tce": spellAbility("int"),

  // BGG p18: Comprehend Languages, and "a number of runes equal to half your proficiency bonus (rounded down)": one, two at
  // 9 and three at 17. The field grants all thirteen, and leaves out the ability the text lets the player choose.
  "feat:rune shaper|bgg": fields({ additionalSpells: [{ ability: { choose: ["int", "wis", "cha"] }, innate: {
    _: { daily: { "1e": ["comprehend languages", RUNE] } }, 9: { daily: { "1e": [RUNE] } }, 17: { daily: { "1e": [RUNE] } },
  } }] }),

  // WBtW p9: "One of your choice of Elvish, Gnomish, Goblin, or Sylvan". The field adds a second, standard one.
  "background:feylost|wbtw": fields({ languageProficiencies: [{ choose: { from: ["elvish", "gnomish", "goblin", "sylvan"] } }] }),
};
