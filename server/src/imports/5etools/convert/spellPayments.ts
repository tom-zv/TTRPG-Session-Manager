import { isDeepStrictEqual } from "node:util";
import type { PcCastTerms, PcCatalogSpellFilter, PcSpellTerms } from "shared/DTO/pcCatalog/types.js";
import { isRecord } from "./primitives.js";

export interface SpellPayment {
  /** Absent for a listed spell the record gives no cast of its own (it takes away the free use upstream states), or with `shortRest`. */
  terms?: PcSpellTerms;
  withSlot: boolean;
  /** How this cast differs from the spell's own. */
  castTerms?: PcCastTerms;
  prepared?: true;
  /** The listed spells a bare list's payment is for. The others stay ordinary. */
  only?: string[];
  /** Upstream's daily uses, which the record also gives back on a Short Rest. Keeps the daily grant, so a held row keeps its pool. */
  shortRest?: true;
  /** The listed spells the record casts at will, beside the payment of the others. */
  atWill?: string[];
}

/** Cast as often as the player likes, spending nothing. */
export const AT_WILL: SpellPayment = { terms: { kind: "atWill" }, withSlot: false };

export interface SpellPaymentRule extends SpellPayment {
  /** The name of the package it belongs to. Absent for a record's only, unnamed one. */
  package?: string;
  level: string;
  ability?: string | { choose: string[] };
  resourceName?: string;
  /** Absent when the level is a bare list of spells. */
  bucket?: "daily" | "resource" | "ritual" | "rest" | "will";
  quantity?: string;
  spells: (string | { choose: string; count?: number })[];
  mode?: "prepared" | "known";
  /** When a separate prepared list grants the same spell, attach both payments to one copy at this level. */
  mergePrepared?: { spell: string; at: string };
  /** The record gives none of these as a lasting grant. */
  omit?: true;
}

const once = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" } as const;
const guardian: SpellPaymentRule = {
  level: "10", ability: "wis", bucket: "rest", quantity: "1", spells: ["augury|xphb", "clairvoyance|xphb"],
  terms: { ...once, per: "group", bucketId: "consult-the-spirits" }, withSlot: false,
};
const elements: SpellPaymentRule = {
  level: "6", ability: "wis", bucket: "resource", quantity: "1", resourceName: "Rage",
  spells: ["daylight|xphb", "water walk|xphb", "wind wall|xphb"],
  terms: { kind: "resource", resourceKey: "rages", amount: 1 }, withSlot: false,
};
const onceLong = { ...once, recovery: "long" } as const;
const wizardPrepared = (level: string, spell: string): SpellPaymentRule => ({
  level, bucket: "daily", quantity: "1", spells: [spell], mergePrepared: { spell, at: level }, terms: onceLong, withSlot: true,
});
const anyMental = { choose: ["int", "wis", "cha"] };
/** EFA pp. 39-42: each prepared spell of a Mark once per Long Rest, or with slots. */
const markSpells = (level: string, ...spells: string[]): SpellPaymentRule => ({
  level, mode: "prepared", ability: anyMental, bucket: "daily", quantity: "1", spells, terms: onceLong, withSlot: true,
});
// XGE p. 9: a bare list with one shared use, as the reprint's `rest` bucket has.
const consult: SpellPaymentRule = { level: "10", spells: ["augury", "clairvoyance"], terms: guardian.terms, withSlot: false };
// XGE p. 14 and XPHB p. 65. The Long Rest use belongs to the mantle (featureUses/bard.ts), which stands while it is concentrated on.
// Its casts of Command count nothing. The prepared Command is a sibling.
const mantle = (spell: string): SpellPaymentRule => ({
  level: "6", spells: [spell], ...AT_WILL,
  castTerms: { takes: "bonus action", note: "Only while Mantle of Majesty stands. The Command cast as it starts takes nothing more: cast that one in the encounter form and choose Nothing under Takes." },
});
const ritual = { bucket: "ritual", terms: { kind: "ritual" }, withSlot: false } as const;
const SCHOOLS = {
  Abjuration: "A", Conjuration: "C", Divination: "D", Enchantment: "E", Evocation: "V", Illusion: "I", Necromancy: "N", Transmutation: "T",
};
/** AU p. 33: the school's chosen spell of level 7 or lower, once per Long Rest or with slots. */
const signatureArcanum = Object.entries(SCHOOLS).map(([name, code]): SpellPaymentRule => ({
  package: name, level: "_", mode: "prepared", bucket: "daily", quantity: "1", spells: [{ choose: `level=1;2;3;4;5;6;7|school=${code}` }],
  terms: onceLong, withSlot: true,
}));
/** AU p. 33: Rote Casting casts the school's level 1 spell without a slot and with no limit, and slots pay too. */
const roteCasting = Object.entries(SCHOOLS).map(([name, code]): SpellPaymentRule => ({
  package: name, level: "_", mode: "prepared", bucket: "will", spells: [{ choose: `level=1|school=${code}` }],
  terms: { kind: "atWill" }, withSlot: true,
}));
/** EFA p. 45: the one spell, whichever package names it, once per Short or Long Rest or with slots. Upstream has it as daily. */
const aberrantMagic = Object.entries({
  "Mark of Handling": "animal shapes|xphb", "Mark of Storm": "control weather|xphb", "Mark of Making": "demiplane|xphb",
  "Mark of Hospitality": "heroes' feast|xphb", "Mark of Warding": "maze|xphb", "Mark of Sentinel": "mind blank|xphb",
  "Mark of Passage": "plane shift|xphb", "Mark of Shadow": "project image|xphb", "Mark of Healing": "regenerate|xphb",
  "Mark of Scribing": "symbol|xphb", "Mark of Finding": "teleport|xphb", "Mark of Detection": "true seeing|xphb",
  "Sorcerer Spell": { choose: "level=1;2;3;4;5;6;7;8|class=Sorcerer" },
}).map(([name, spell]): SpellPaymentRule => ({
  package: name, level: "_", mode: "prepared", ability: anyMental, bucket: "daily", quantity: "1", spells: [spell], terms: once, withSlot: true,
}));
/** Once per Long Rest for each listed spell. A bare prepared list, so a class's prepared spell also takes slots. */
const freeCast = (level: string, ...spells: string[]): SpellPaymentRule => ({
  level, mode: "prepared", spells, terms: onceLong, withSlot: true,
});
/** A lineage's or species' spells, one use each per Long Rest. Upstream states no allowance at all. */
const lineageCast = (
  level: string, mode: "innate" | "known", ability: SpellPaymentRule["ability"], spells: string[], withSlot = false, only?: string[],
): SpellPaymentRule => ({
  level, ...(mode === "known" ? { mode } : {}), ability, spells, terms: onceLong, withSlot, ...(only ? { only } : {}),
});
/** The 2024 and WoW Paladin share Paladin's Smite and Faithful Steed (XPHB pp. 110-111). */
const paladin = [freeCast("2", "divine smite|xphb"), freeCast("5", "find steed|xphb")];
/** XPHB p. 155: Contact Patron casts the prepared Contact Other Plane once without a slot. */
const contactPatron = [freeCast("9", "contact other plane|xphb")];
/**
 * Sorcery Points as a second way to cast, on the feature that prints it: its own copy of the spell, beside the subclass's
 * row, which takes the slots. From the level the Sorcerer holds both the feature and the spell.
 */
const forPoints = (level: number, amount: number, ...spells: string[]): PrintedSpell[] => spells.map(spell => (
  { spell, level, terms: { kind: "resource", resourceKey: "sorcery-points", amount }, withSlot: false }
));
/** One Channel Divinity for a cast on its own terms: the feature's own copies of the spells, from these levels. */
const channeled = (castTerms: PcCastTerms, ...from: [level: number, ...spells: string[]][]): PrintedSpell[] => from.flatMap(([level, ...spells]) => spells.map(spell => (
  { spell, level, terms: { kind: "resource", resourceKey: "channel-divinity", amount: 1 }, withSlot: false, castTerms }
)));
/** Psionic Sorcery (TCE and XPHB, Aberrant 6): points equal to the level of a Psionic Spells spell. Mind Sliver is a cantrip. */
const psionicSorcery = (hadar: string, whispers: string, calm: string, thoughts: string, hunger: string, sending: string,
  tentacles: string, aberration: string, bond: string, telekinesis: string): PrintedSpell[] => [
  ...forPoints(6, 1, hadar, whispers), ...forPoints(6, 2, calm, thoughts), ...forPoints(6, 3, hunger, sending),
  ...forPoints(7, 4, tentacles, aberration), ...forPoints(9, 5, bond, telekinesis),
];
/** Eldritch Hex (XPHB and WoW, Great Old One 10) keeps Hex prepared, which upstream lists as a spell of the feature's own. */
const eldritchHex: SpellPaymentRule = { level: "10", spells: ["hex|xphb"], prepared: true, withSlot: true };
/** Star Map: TCE p. 38 counts Proficiency Bonus, XPHB p. 88 the Wisdom modifier. */
const starMap = (level: string, spell: string, capacity: Extract<PcSpellTerms, { kind: "limited" }>["capacity"]): SpellPaymentRule => ({
  level, mode: "prepared", spells: [spell], terms: { ...onceLong, capacity }, withSlot: true,
});
const wisdomMap = starMap("3", "guiding bolt|xphb", { kind: "ability", ability: "wis" });
const proficiencyMap = starMap("2", "guiding bolt", { kind: "proficiency" });
/** Upstream has a use per day where the record prints none: the spell stays listed, without a free cast. */
const noCast = (level: string, mode: "prepared" | undefined, quantity: string, spell: string, ability?: "wis"): SpellPaymentRule => ({
  level, ...(mode ? { mode } : {}), ...(ability ? { ability } : {}), bucket: "daily", quantity, spells: [spell], withSlot: false,
});
/**
 * PHB pp. 110-111: "once using a warlock spell slot. You can't do so again until you finish a long rest." Upstream has only
 * the use, which keeps its daily grant and so its pool.
 */
const pactCast = (spell: string): SpellPaymentRule[] => [
  { level: "_", bucket: "daily", quantity: "1e", spells: [spell], terms: { kind: "pactSlot" }, withSlot: false },
];
/** PHB pp. 80-81: a spell's basic Ki cost. More Ki for a higher level is entered by hand. */
const kiCast = (level: string, amount: number, ...spells: string[]): SpellPaymentRule[] => [{
  level, ability: "wis", bucket: "resource", quantity: String(amount), resourceName: "Ki", spells,
  terms: { kind: "resource", resourceKey: "ki-points", amount }, withSlot: false,
}];
/** PHB p. 80: Shadow Arts, which its own feature record prints and the subclass lists. */
const shadowArts = kiCast("3", 2, "darkness", "darkvision", "pass without trace", "silence");
/** PHB p. 79: Tranquility is an effect at the end of a Long Rest, not a cast. */
const tranquility = [noCast("11", undefined, "1", "sanctuary", "wis")];

const rules = new Map<string, SpellPaymentRule[]>([
  ["subclass:shadow|monk|phb|phb", shadowArts],
  ["subclass:shadow|monk|xphb|phb", shadowArts],
  ["subclass:sun soul|monk|xphb|xge", kiCast("6", 2, "burning hands")],
  ["subclass:sun soul|monk|phb|xge", kiCast("6", 2, "burning hands")],
  ["optionalFeature:breath of winter|phb", kiCast("_", 6, "cone of cold")],
  ["optionalFeature:clench of the north wind|phb", kiCast("_", 3, "hold person")],
  ["optionalFeature:eternal mountain defense|phb", kiCast("_", 5, "stoneskin")],
  ["optionalFeature:fist of four thunders|phb", kiCast("_", 2, "thunderwave")],
  ["optionalFeature:flames of the phoenix|phb", kiCast("_", 4, "fireball")],
  ["optionalFeature:gong of the summit|phb", kiCast("_", 3, "shatter")],
  ["optionalFeature:mist stance|phb", kiCast("_", 4, "gaseous form")],
  ["optionalFeature:ride the wind|phb", kiCast("_", 4, "fly")],
  ["optionalFeature:river of hungry flame|phb", kiCast("_", 5, "wall of fire")],
  ["optionalFeature:rush of the gale spirits|phb", kiCast("_", 2, "gust of wind")],
  ["optionalFeature:sweeping cinder strike|phb", kiCast("_", 2, "burning hands")],
  ["optionalFeature:wave of rolling earth|phb", kiCast("_", 6, "wall of stone")],
  ["optionalFeature:bewitching whispers|phb", pactCast("compulsion")],
  ["optionalFeature:dreadful word|phb", pactCast("confusion")],
  ["optionalFeature:minions of chaos|phb", pactCast("conjure elemental")],
  ["optionalFeature:mire the mind|phb", pactCast("slow")],
  ["optionalFeature:sculptor of flesh|phb", pactCast("polymorph")],
  ["optionalFeature:sign of ill omen|phb", pactCast("bestow curse")],
  ["optionalFeature:thief of five fates|phb", pactCast("bane")],
  ["class:paladin|xphb", paladin],
  ["class:paladin|wow", paladin],
  ["class:warlock|xphb", contactPatron],
  ["class:warlock|wow", contactPatron],
  ["subclass:stars|druid|phb|tce", [proficiencyMap]],
  ["subclass:stars|druid|xphb|tce", [proficiencyMap]],
  ["subclass:stars|druid|xphb|xphb", [wisdomMap]],
  ["subclass:stars|druid|wow|wow", [wisdomMap]],
  // EFA p. 21: Faerie Fire without a slot, Intelligence modifier times.
  ["subclass:cartographer|artificer|efa|efa", [{
    level: "3", mode: "prepared", spells: ["faerie fire|xphb", "guiding bolt|xphb", "healing word|xphb"], only: ["faerie fire|xphb"],
    terms: { ...onceLong, capacity: { kind: "ability", ability: "int" } }, withSlot: true,
  }]],
  // XPHB p. 175: each of the two once without a slot.
  ["subclass:illusionist|wizard|xphb|xphb", [freeCast("6", "summon beast|xphb", "summon fey|xphb")]],
  ["subclass:necromancer|wizard|xphb|au", [wizardPrepared("6", "animate dead|xphb")]],
  ["subclass:transmuter|wizard|xphb|au", [wizardPrepared("3", "alter self|xphb"), wizardPrepared("10", "polymorph|xphb")]],
  // FRHoF p. 17: the once per Long Rest changes a casting, which the feature's own counter holds.
  ["subclass:moon|bard|xphb|frhof", [noCast("6", "prepared", "1e", "moonbeam|xphb")]],
  ["subclass:open hand|monk|phb|phb", tranquility],
  ["subclass:open hand|monk|xphb|phb", tranquility],
  ["feat:boon of revelry|frhof", [freeCast("_", "otto's irresistible dance|xphb")]],
  ["feat:treacherous allure|abh", [freeCast("_", "charm person|xphb")]],
  // ABH: Spider Climb and the chosen spell, each once.
  ["feat:vampire touched|abh", [{
    level: "_", mode: "prepared", spells: ["spider climb|xphb", { choose: "level=1|school=E;I" }], terms: onceLong, withSlot: true,
  }]],
  // MPMM pp. 5 and 15.
  ["species:aarakocra|mpmm", [lineageCast("3", "innate", anyMental, ["gust of wind"], true)]],
  ["species:firbolg|mpmm", [lineageCast("1", "innate", anyMental, ["detect magic", "disguise self"], true)]],
  // DMG p. 282: 1/day each, and Nondetection at will.
  ["species:gnome (deep)|dmg", [{
    ...lineageCast("1", "known", "int", ["nondetection", "blindness/deafness", "blur", "disguise self"],
      false, ["blindness/deafness", "blur", "disguise self"]),
    atWill: ["nondetection"],
  }]],
  // VRGR p. 18: each once, or with slots.
  ["species:hexblood|vrgr", [lineageCast("1", "known", anyMental, ["disguise self", "hex"], true)]],
  // EEPC p. 9 and ERLW pp. 39-51: once with the trait for each spell, no slots.
  ["lineage:air|genasi|eepc|eepc", [lineageCast("1", "known", "con", ["levitate"])]],
  ["lineage:earth|genasi|eepc|eepc", [lineageCast("1", "known", "con", ["pass without trace"])]],
  ["lineage:mark of warding|dwarf|phb|erlw", [lineageCast("1", "known", "int", ["alarm", "mage armor"])]],
  ["lineage:variant; mark of detection|half-elf|phb|erlw", [
    lineageCast("1", "innate", "wis", ["detect magic", "detect poison and disease"]),
  ]],
  ["lineage:variant; mark of finding|half-orc|phb|erlw", [lineageCast("1", "innate", "wis", ["hunter's mark"])]],
  ["lineage:variant; mark of finding|human|phb|erlw", [lineageCast("1", "innate", "wis", ["hunter's mark"])]],
  ["lineage:mark of healing|halfling|phb|erlw", [lineageCast("1", "innate", "wis", ["cure wounds"])]],
  ["lineage:mark of hospitality|halfling|phb|erlw", [lineageCast("1", "known", "cha",
    ["prestidigitation#c", "purify food and drink", "unseen servant"], false, ["purify food and drink", "unseen servant"])]],
  ["lineage:mark of making|human|phb|erlw", [lineageCast("1", "known", "int", ["mending#c", "magic weapon"], false, ["magic weapon"])]],
  // ERLW pp. 42 and 47, DMG p. 286: each once per Short or Long Rest, no slots.
  ["lineage:mark of handling|human|phb|erlw", [{
    level: "1", mode: "known", ability: "wis", bucket: "rest", quantity: "1", spells: ["animal friendship", "speak with animals"],
    terms: once, withSlot: false,
  }]],
  ["lineage:mark of scribing|gnome|phb|erlw", [{
    level: "1", ability: "int", bucket: "rest", quantity: "1", spells: ["comprehend languages"], terms: once, withSlot: false,
  }]],
  ["lineage:eladrin|elf|phb|dmg", [{
    level: "1", mode: "known", ability: "cha", bucket: "rest", quantity: "1", spells: ["misty step"], terms: once, withSlot: false,
  }]],
  // MTF p. 22: Tenser's Floating Disk comes back on a Short Rest too. Arcane Lock at 5 does not.
  ["lineage:mammon|tiefling|phb|mtf", [{
    level: "3", ability: "cha", bucket: "daily", quantity: "1", spells: ["tenser's floating disk"], shortRest: true, withSlot: false,
  }]],
  ["lineage:mark of passage|human|phb|erlw", [lineageCast("1", "known", "dex", ["misty step"])]],
  ["lineage:mark of sentinel|human|phb|erlw", [lineageCast("1", "known", "wis", ["shield"])]],
  ["feat:boon of magic school mastery|au", [...roteCasting, ...signatureArcanum]],
  // PHB p. 110: at will. The Long Rest it names is per target creature, which stays text.
  ["optionalFeature:chains of carceri|phb", [{
    level: "_", bucket: "daily", quantity: "1e", spells: ["hold monster"], terms: { kind: "atWill" }, withSlot: false,
  }]],
  // XPHB p. 173: See Invisibility is one of the options chosen on each use of the feature, not a spell the Diviner always has.
  ["subclass:diviner|wizard|xphb|xphb", [{ level: "10", spells: ["see invisibility|xphb"], omit: true, withSlot: false }]],
  ["feat:boon of siberys|efa", aberrantMagic],
  ["subclass:spiritual guardian|barbarian|xphb|wow", [guardian]],
  ["subclass:spiritual guardian|shaman|wow|wow", [guardian]],
  ["subclass:ancestral guardian|barbarian|phb|xge", [consult]],
  ["subclass:ancestral guardian|barbarian|xphb|xge", [consult]],
  ["subclass:glamour|bard|phb|xge", [mantle("command")]],
  ["subclass:glamour|bard|xphb|xge", [mantle("command")]],
  ["subclass:glamour|bard|xphb|xphb", [mantle("command|xphb")]],
  ["feat:fey teleportation|xge", [{
    level: "_", ability: "int", bucket: "daily", quantity: "1", spells: ["misty step"], terms: once, withSlot: false,
  }]],
  ["feat:mark of handling|efa", [markSpells("_", "animal friendship|xphb", "speak with animals|xphb")]],
  ["feat:mark of hospitality|efa", [
    markSpells("_", "purify food and drink|xphb", "unseen servant|xphb"), markSpells("3", "calm emotions|xphb"),
  ]],
  ["feat:mark of warding|efa", [markSpells("_", "alarm|xphb", "mage armor|xphb"), markSpells("3", "arcane lock|xphb")]],
  ["lineage:earth|genasi|mpmm|mpmm", [{
    level: "5", ability: anyMental, spells: ["pass without trace"], terms: onceLong, withSlot: true,
  }]],
  ["subclass:elements|barbarian|xphb|wow", [elements]],
  ["subclass:elements|shaman|wow|wow", [elements]],
  ["subclass:shadow|monk|xphb|xphb", [{
    level: "3", ability: "wis", bucket: "resource", quantity: "1", resourceName: "Focus Point", spells: ["darkness|xphb"],
    terms: { kind: "resource", resourceKey: "focus-points", amount: 1 }, withSlot: false,
  }]],
  ["subclass:shadow|sorcerer|xphb|rhw", [{
    level: "6", bucket: "resource", quantity: "3", resourceName: "Sorcery Point", spells: ["summon beast|xphb"],
    terms: { kind: "resource", resourceKey: "sorcery-points", amount: 3 }, withSlot: false,
  }]],
  ["subclass:great old one|warlock|xphb|xphb", [eldritchHex]],
  ["subclass:great old one|warlock|wow|wow", [eldritchHex]],
  ["subclass:phantom|rogue|xphb|rhw", [{
    level: "9", ability: "dex", bucket: "rest", quantity: "1", spells: ["speak with dead|xphb"], terms: once, withSlot: false,
  }]],
  // VGM p. 107: "once you cast either spell" means that spell, as the MPMM reprint prints. No slots.
  ["species:firbolg|vgm", [{
    level: "1", mode: "known", ability: "wis", bucket: "rest", quantity: "1", spells: ["detect magic", "disguise self"],
    terms: once, withSlot: false,
  }]],
  // ERLW p. 52: the mark's chosen spell once per Short or Long Rest, no slots.
  ["feat:aberrant dragonmark|erlw", [{
    level: "_", ability: "con", bucket: "rest", quantity: "1", spells: [{ choose: "level=1|class=Sorcerer" }], terms: once, withSlot: false,
  }]],
  ["feat:servo crafting|psk", [{ ...ritual, level: "_", spells: ["find familiar"] }]],
  // PHB p. 110: two rituals of level 1 from any class's list, cast as rituals only.
  ["optionalFeature:book of ancient secrets|phb", [{
    ...ritual, level: "_", ability: "cha", spells: [{ choose: "Components & Miscellaneous=ritual|level=1", count: 2 }],
  }]],
  ["optionalFeature:fiendish vigor|xphb", [{ level: "_", spells: ["false life|xphb"], ...AT_WILL, castTerms: { highest: true } }]],
  ["optionalFeature:pact of the chain|phb", [{ ...ritual, level: "_", ability: "cha", spells: ["find familiar"] }]],
  ["feat:aberrant dragonmark|efa", [{
    level: "_", mode: "prepared", ability: "con", bucket: "rest", quantity: "1",
    spells: [{ choose: "level=1|class=Sorcerer" }], terms: once, withSlot: true,
  }]],
  ["subclass:alchemist|artificer|efa|efa", [{
    level: "9", bucket: "daily", quantity: "int", spells: ["lesser restoration|xphb"], withSlot: false,
    terms: { ...once, recovery: "long", capacity: { kind: "ability", ability: "int" } },
  }, {
    // EFA p. 14. Chemical Mastery casts this level-six spell before the class could ever pay for it with slots.
    level: "15", bucket: "daily", quantity: "1", spells: ["tasha's bubbling cauldron|xphb"], withSlot: false, terms: onceLong,
  }]],
  ["subclass:archfey|warlock|xphb|xphb", [{
    level: "_", bucket: "daily", quantity: "cha", spells: ["misty step|xphb"], mergePrepared: { spell: "misty step|xphb", at: "3" }, withSlot: true,
    terms: { ...once, recovery: "long", capacity: { kind: "ability", ability: "cha" } },
  }]],
  ["lineage:gnome; forest gnome lineage|gnome|xphb|xphb", [{
    level: "1", ability: { choose: ["int", "wis", "cha"] }, bucket: "daily", quantity: "pb",
    spells: ["speak with animals|xphb"], prepared: true, withSlot: true,
    terms: { ...once, recovery: "long", capacity: { kind: "proficiency" } },
  }]],
  ["subclass:wild heart|barbarian|xphb|xphb", [
    { ...ritual, level: "3", spells: ["beast sense|xphb", "speak with animals|xphb"] },
    { ...ritual, level: "10", spells: ["commune with nature|xphb"] },
  ]],
  // PHB p. 50, on either Barbarian. It names no casting ability (design D7).
  ...["phb", "xphb"].map((source): [string, SpellPaymentRule[]] => [`subclass:totem warrior|barbarian|${source}|phb`, [
    { ...ritual, level: "3", spells: ["beast sense", "speak with animals"] },
    { ...ritual, level: "10", spells: ["commune with nature"] },
  ]]),
  ["subclass:banneret|fighter|xphb|frhof", [{ ...ritual, level: "3", ability: "cha", spells: ["comprehend languages|xphb"] }]],
  ["feat:strixhaven mascot|scc", [{ ...ritual, level: "_", spells: ["find familiar"] }]],
  ["optionalFeature:pact of the chain|xphb", [{
    ...ritual, level: "_", ability: "cha", spells: ["find familiar|xphb"], terms: { kind: "chain" },
  }]],
  // WoW p. 64: a Magic action without a slot, in place of the spell's hour, and no ritual of its own.
  ["optionalFeature:pact of the legion|wow", [{
    level: "_", ability: "cha", spells: ["find familiar|xphb"], terms: { kind: "chain", noRitual: true }, withSlot: false,
  }]],
]);

/** A spell the record prints and upstream's list leaves out. Without `terms` it is only known. */
export interface PrintedSpell {
  spell: string;
  level?: number;
  terms?: PcSpellTerms;
  withSlot?: boolean;
  castTerms?: PcCastTerms;
  /** The casting ability of a record whose class casts no spells. */
  ability?: "wis";
  /** Written in the class's spellbook instead of granted. */
  book?: true;
}

export interface SpellAddition extends PrintedSpell {
  /** The name of the package it belongs to. Absent for a record's only, unnamed one. */
  package?: string;
  /** A listed spell the record must still hold at this place, so a change of the pinned data drops the addition. */
  anchor: { mode: "known" | "prepared"; level: string; spell: string };
}

/** A feature's free cast that comes later than the list naming its spell: its own grant, at the feature's level. */
const later = (anchor: SpellAddition["anchor"], level: number, packageName?: string): SpellAddition => ({
  ...(packageName ? { package: packageName } : {}), anchor, spell: anchor.spell, level, terms: onceLong, withSlot: false,
});
/** XPHB p. 148: Dragon Companion at 18. The class's own prepared row takes the slots. */
const dragon = { mode: "prepared", level: "9", spell: "summon dragon|xphb" } as const;
/** TCE p. 14: Restorative Reagents casts a spell the Alchemist list lacks, Intelligence modifier times. */
const reagents: SpellAddition = {
  anchor: { mode: "prepared", level: "9", spell: "gaseous form" }, spell: "lesser restoration", level: 9,
  terms: { ...onceLong, capacity: { kind: "ability", ability: "int" } }, withSlot: false,
};
/**
 * TCE p. 58: Fey Reinforcements at 11 teaches Summon Fey, which the list leaves out, and casts it once without a slot.
 * XPHB reprints the spell, and its class takes the reprint: a selection that keeps only that one has no TCE spell to open.
 */
const feyReinforcements = (source: "tce" | "xphb"): SpellAddition => ({
  anchor: { mode: "known", level: "9", spell: "dispel magic" }, spell: `summon fey|${source}`, level: 11, terms: onceLong, withSlot: true,
});
const additions = new Map<string, SpellAddition[]>([
  // XPHB p. 125: Fey Reinforcements at 11.
  ["subclass:fey wanderer|ranger|xphb|xphb", [later({ mode: "known", level: "9", spell: "summon fey|xphb" }, 11)]],
  ["subclass:fey wanderer|ranger|phb|tce", [feyReinforcements("tce")]],
  ["subclass:fey wanderer|ranger|xphb|tce", [feyReinforcements("xphb")]],
  ["subclass:draconic|sorcerer|xphb|xphb", [later(dragon, 18)]],
  ["subclass:draconic|evoker|wow|wow", ["Augmentation", "Devastation", "Preservation"].map(name => later(dragon, 18, name))],
  ["subclass:alchemist|artificer|tce|tce", [reagents]],
  ["subclass:alchemist|artificer|efa|tce", [reagents]],
  // EFA p. 39: Magical Detection names Detect Poison and Disease, which upstream's list leaves out.
  ["feat:mark of detection|efa", [{
    anchor: { mode: "prepared", level: "_", spell: "detect magic|xphb" }, spell: "detect poison and disease|xphb",
    terms: onceLong, withSlot: true,
  }]],
  // ERLW pp. 50-51: one more spell of the mark's trait from 3, with the trait only.
  ["lineage:mark of warding|dwarf|phb|erlw", [{
    anchor: { mode: "known", level: "1", spell: "mage armor" }, spell: "arcane lock", level: 3, terms: onceLong, withSlot: false,
  }]],
  ["lineage:variant; mark of storm|half-elf|phb|erlw", [{
    anchor: { mode: "known", level: "1", spell: "gust|xge#c" }, spell: "gust of wind", level: 3, terms: onceLong, withSlot: false,
  }]],
]);

const mistyWanderer = (spell: string): PrintedSpell => ({
  spell, level: 15, terms: { ...onceLong, capacity: { kind: "ability", ability: "wis" } }, withSlot: false,
});

/** Features upstream gives no spell list at all. They get a package of their own, and only while that stays so. */
const printedSpells = new Map<string, PrintedSpell[]>([
  // XPHB p. 77: beside the domain's own rows, which take the slots. Both spells are prepared from 3.
  ["subclassFeature:war god's blessing|cleric|xphb|war|xphb|6|xphb", channeled({ brief: true }, [6, "shield of faith|xphb", "spiritual weapon|xphb"])],
  // FRHoF p. 18: the Divination spells of the domain's own table, each from the level that the table prepares it.
  ["subclassFeature:mind magic|cleric|xphb|knowledge|frhof|3|frhof", channeled({ takes: "action", noMaterials: true },
    [3, "comprehend languages|xphb", "detect magic|xphb", "detect thoughts|xphb", "identify|xphb", "mind spike|xphb"],
    [5, "tongues|xphb"], [7, "arcane eye|xphb"], [9, "legend lore|xphb", "scrying|xphb"])],
  // TCE p. 56: learned as Ranger spells, so slots pay too, and each once without one.
  ["classFeature:primal awareness|ranger|phb|3|tce", ([
    [3, "speak with animals"], [5, "beast sense"], [9, "speak with plants"], [13, "locate creature"], [17, "commune with nature"],
  ] as const).map(([level, spell]) => ({ spell, level, terms: onceLong, withSlot: true }))],
  // EFA p. 21: the caster must hold one of their maps. No spell slot pays for this grant.
  ["subclassFeature:superior atlas|artificer|efa|cartographer|efa|15|efa", [
    { spell: "find the path|xphb", level: 15, terms: onceLong, withSlot: false },
  ]],
  // RHW p. 16: the subclass's own prepared row takes the slots from 17.
  ["subclassFeature:refined reanimation|artificer|efa|reanimator|rhw|15|rhw", [
    { spell: "raise dead|xphb", level: 15, terms: onceLong, withSlot: false },
  ]],
  // TCE p. 14: each once, without preparing it.
  ["subclassFeature:chemical mastery|artificer|tce|alchemist|tce|15|tce", ["greater restoration", "heal"].map(spell =>
    ({ spell, level: 15, terms: onceLong, withSlot: false }))],
  // XPHB p. 160: beside Steps of the Fey, whose uses it does not touch.
  ["subclassFeature:bewitching magic|warlock|xphb|archfey|xphb|14|xphb", [{ spell: "misty step|xphb", level: 14, ...AT_WILL,
    castTerms: { takes: "nothing", note: "Right after an Enchantment or Illusion spell that you cast with an action and a spell slot." } }]],
  // PHB p. 69.
  ["subclassFeature:thousand forms|druid|phb|moon|phb|14|phb", [{ spell: "alter self", level: 14, ...AT_WILL }]],
  ["subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce", psionicSorcery(
    "arms of Hadar", "dissonant whispers", "calm emotions", "detect thoughts", "hunger of Hadar", "sending",
    "Evard's black tentacles", "summon aberration|tce", "Rary's telepathic bond", "telekinesis",
  )],
  ["subclassFeature:psionic sorcery|sorcerer|xphb|aberrant|xphb|6|xphb", psionicSorcery(
    "arms of hadar|xphb", "dissonant whispers|xphb", "calm emotions|xphb", "detect thoughts|xphb", "hunger of hadar|xphb",
    "sending|xphb", "evard's black tentacles|xphb", "summon aberration|xphb", "rary's telepathic bond|xphb", "telekinesis|xphb",
  )],
  // XGE p. 50: "by spending 2 sorcery points or by expending a spell slot". The subclass's row takes the slot.
  ["subclassFeature:eyes of the dark|sorcerer|phb|shadow|xge|1|xge", forPoints(3, 2, "darkness")],
  // DSotDQ pp. 35-36: from 6, one free level 1 spell of each phase. "Only while that phase is current" is the table's.
  ["subclassFeature:waxing and waning|sorcerer|phb|lunar|dsotdq|6|dsotdq", ["shield", "ray of sickness", "color spray"].map(spell =>
    ({ spell, level: 6, terms: onceLong, withSlot: false }))],
  // PHB p. 76: 8 Ki, beside the 4 the feature itself costs.
  ["classFeature:empty body|monk|phb|18|phb", [{
    spell: "astral projection", level: 18, ability: "wis", terms: { kind: "resource", resourceKey: "ki-points", amount: 8 }, withSlot: false,
  }]],
  // XGE p. 22: one use per Long Rest among the three, cast after a Short Rest (the timing stays text). No slot or material.
  ["subclassFeature:walker in dreams|druid|phb|dreams|xge|14|xge", ["dream", "scrying", "teleportation circle"].map(spell => ({
    spell, level: 14, terms: { ...onceLong, per: "group", bucketId: "walker-in-dreams" }, withSlot: false,
  }))],
  // TCE p. 58 and XPHB p. 125: Misty Step without a slot, Wisdom modifier times. The subclass's own row takes the slots.
  ["subclassFeature:misty wanderer|ranger|phb|fey wanderer|tce|15|tce", [mistyWanderer("misty step")]],
  ["subclassFeature:misty wanderer|ranger|xphb|fey wanderer|xphb|15|xphb", [mistyWanderer("misty step|xphb")]],
  // AU p. 9: one free Dispel Magic per Short or Long Rest. Spending Channel Divinity to restore it is by hand.
  ["subclassFeature:dispelling recovery|cleric|xphb|arcana|au|6|au", [{ spell: "dispel magic|xphb", level: 6, terms: once, withSlot: false }]],
  // RHW p. 17: a cantrip the Bard knows.
  ["subclassFeature:channeler|bard|xphb|spirits|rhw|3|rhw", [{ spell: "guidance|xphb", level: 3 }]],
  // PHB pp. 118-119: added to the spellbook. The Shapechanger also casts it on itself once without a slot.
  ["subclassFeature:undead thralls|wizard|phb|necromancy|phb|6|phb", [{ spell: "animate dead", level: 6, book: true }]],
  ["subclassFeature:shapechanger|wizard|phb|transmutation|phb|10|phb", [
    { spell: "polymorph", level: 10, book: true }, { spell: "polymorph", level: 10, terms: once, withSlot: false },
  ]],
  // FRHoF p. 39, Wish Magic: every level 1 spell of the XPHB Sorcerer list with a casting time of an action. The feat's
  // one use pays (`metadata.spellUse`).
  ["feat:genie magic|frhof", [
    "burning hands", "charm person", "chromatic orb", "color spray", "comprehend languages", "detect magic", "disguise self",
    "false life", "fog cloud", "grease", "ice knife", "mage armor", "magic missile", "ray of sickness", "silent image", "sleep",
    "thunderwave", "witch bolt",
  ].map(name => ({ spell: `${name}|xphb` }))],
]);

/** Spells the player picks from their own spellbook, on a feature upstream gives no spell list. */
export interface SpellbookPick {
  key: string;
  label: string;
  count: number;
  level: number;
  filter: PcCatalogSpellFilter;
  mode: "innate" | "prepared";
  terms: PcSpellTerms;
  withSlot: boolean;
}

const masteryPick = (level: 1 | 2, pick: Pick<SpellbookPick, "mode" | "terms" | "withSlot">, castingUnit?: "action"): SpellbookPick => ({
  key: `spell-mastery-${level}`, label: `Spell Mastery: a level ${level} ${castingUnit ? "action " : ""}spell in your spellbook`, count: 1, level: 18,
  filter: { levels: [level], inSpellbook: true, ...(castingUnit ? { castingUnit } : {}) }, ...pick,
});
const signatureSpells: SpellbookPick = {
  key: "signature-spells", label: "Signature Spells: level 3 spells in your spellbook", count: 2, level: 20,
  filter: { levels: [3], inSpellbook: true }, mode: "prepared", terms: once, withSlot: true,
};
const spellbookPicks = new Map<string, SpellbookPick[]>([
  // XPHB p. 167: casting time of an action, always prepared, at will at the spell's own level. The WoW Mage uses these records.
  ["classFeature:spell mastery|wizard|xphb|18|xphb", ([1, 2] as const).map(level =>
    masteryPick(level, { mode: "prepared", terms: { kind: "atWill" }, withSlot: true }, "action"))],
  ["classFeature:signature spells|wizard|xphb|20|xphb", [signatureSpells]],
  // PHB p. 112: any casting time, "when you have them prepared". The book's own prepared entry takes the slots.
  ["classFeature:spell mastery|wizard|phb|18|phb", ([1, 2] as const).map(level =>
    masteryPick(level, { mode: "innate", terms: { kind: "atWill", whilePrepared: true }, withSlot: false }))],
  ["classFeature:signature spells|wizard|phb|20|phb", [signatureSpells]],
]);

export const reviewedSpellbookPicks = (key: string): SpellbookPick[] => spellbookPicks.get(key) ?? [];

/** Package names upstream gets wrong: the Lunar list holds all three phases under the first one's name (DSotDQ p. 34). */
const PACKAGE_LABELS = new Map([
  ["subclass:lunar|sorcerer|phb|dsotdq", "Lunar Spells"],
  ["subclass:lunar|sorcerer|xphb|dsotdq", "Lunar Spells"],
]);

export const reviewedPackageLabel = (key: string): string | undefined => PACKAGE_LABELS.get(key);

/** Spells upstream lists as known where the record only writes them in the spellbook (AU p. 17). */
const BOOK_SPELLS = new Map([["subclass:necromancer|wizard|xphb|au", ["find familiar|xphb"]]]);

export const writesInBook = (key: string, spell: string): boolean => BOOK_SPELLS.get(key)?.includes(spell) === true;

export function ownPrintedSpells(key: string): PrintedSpell[] {
  return printedSpells.get(key) ?? [];
}

export function reviewedAdditions(key: string, group: Record<string, unknown>): SpellAddition[] {
  return additions.get(key)?.filter(({ package: name, anchor }) => {
    const levels = group[anchor.mode];
    return group.name === name && isRecord(levels) && JSON.stringify(levels[anchor.level] ?? null).includes(JSON.stringify(anchor.spell));
  }) ?? [];
}

/** The sentence most records print under a spell they also give a free use of. */
const SLOT_SENTENCE = /\bYou can also cast (?:it|the spells?|these(?: spells)?|this spell|those spells|either of those spells) using (?:any )?spell slots you have\b/;

/**
 * Reviewed records that allow slots in other words, or print them for a prepared spell without a free use:
 * the sentence above cannot find these, and their prepared grants would otherwise take no slot.
 */
const SLOT_RECORDS = new Set([
  // UA Mystic p8: the chosen spells are cast with slots its psi points create.
  "subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass",
  // TCE: "If you have spell slots of 2nd level or higher, you can cast this spell with them."
  "feat:telepathic|tce",
  // FRHoF: always prepared, cast with any slots you have.
  "feat:emerald enclave fledgling|frhof",
  // XPHB: the chosen rituals are always prepared and can be cast with any slots you have.
  "feat:ritual caster|xphb",
  // XPHB: the book's spells are prepared Warlock spells.
  "optionalFeature:pact of the tome|xphb",
  // WoW: Runic Smite and Faithful Steed keep the spell prepared and give one cast without a slot.
  "class:death knight|wow",
  // RHW: Spiritual Manifestation keeps Spirit Guardians prepared and gives one cast without a slot.
  "subclass:spirits|bard|xphb|rhw",
  // TCE: Grasping Tentacles teaches the Warlock spell and also gives one cast without a slot.
  "subclass:fathomless|warlock|phb|tce",
  "subclass:fathomless|warlock|xphb|tce",
  // XPHB: Telekinetic Master keeps Telekinesis prepared. The 2014 text only gives the feature's own cast.
  "subclass:psi warrior|fighter|xphb|xphb",
  // AU: "You can also cast these prepared spells using any spell slots you have", after Rote Casting and Signature Arcanum.
  "feat:boon of magic school mastery|au",
  // AU: each Adept feat keeps its table's spells prepared once the character has slots of that level. No sentence
  // names the slots, but a prepared spell is cast with them, and this feat source has no class to say so.
  ...["abjuration", "conjuration", "divination", "enchantment", "evocation", "illusion", "necromancy", "transmutation"]
    .map(school => `feat:${school} adept|au`),
]);

/** Whether a record's free-use spells, and its reviewed prepared spells, may also take slots. */
export function spellSlots(key: string, entries: unknown): { daily: boolean; prepared: boolean } {
  const reviewed = SLOT_RECORDS.has(key);
  const text = JSON.stringify(entries ?? []).replace(/\{@\w+ ([^|{}]*)[^{}]*\}/g, "$1");
  return { daily: reviewed || SLOT_SENTENCE.test(text), prepared: reviewed };
}

/**
 * Whether the record's own sentence casts a listed spell as often as the player likes: "at will", "an unlimited number of
 * times", or without a spell slot in a record that names no use, rest or other end to it (the 2024 invocations).
 */
export function castsAtWill(entries: unknown, spell: string): boolean {
  const text = JSON.stringify(entries ?? []);
  const name = `{@spell ${spell.split(/[|#]/)[0]}`.toLowerCase();
  const limited = /\b(?:once|twice|finish|number of times|until you)\b/i.test(text);
  return text.split(/(?<=[.!?])\s+/).some(sentence => {
    const at = sentence.toLowerCase().indexOf(name);
    if (at < 0 || !/[|}]/.test(sentence[at + name.length] ?? "")) return false;
    return /\bat will\b|\ban unlimited number of times\b/i.test(sentence)
      || (!limited && /\bwithout (?:expending|using) a spell slot\b/i.test(sentence));
  });
}

/** Match a complete payment bucket of a single unbranched package, or of the named one. Leave siblings to the ordinary walker. */
export function reviewedPayments(key: string, group: Record<string, unknown>): SpellPaymentRule[] {
  return rules.get(key)?.filter(rule => {
    if (group.name !== rule.package) return false;
    const levels = group[rule.mode ?? "innate"];
    const entry = isRecord(levels) ? levels[rule.level] : undefined;
    if (group.resourceName !== rule.resourceName || !isDeepStrictEqual(group.ability, rule.ability)) return false;
    const listed = !rule.bucket ? entry : isRecord(entry) ? entry[rule.bucket] : undefined;
    const expected = rule.quantity ? { [rule.quantity]: rule.spells } : rule.spells;
    if (!isDeepStrictEqual(listed, expected)) return false;
    if (!rule.mergePrepared) return true;
    const merge = rule.mergePrepared;
    const prepared = isRecord(group.prepared) && group.prepared[merge.at];
    return Array.isArray(prepared) && prepared.filter(spell => spell === merge.spell).length === 1;
  }) ?? [];
}
