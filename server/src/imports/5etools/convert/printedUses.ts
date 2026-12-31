// Reads a printed rest limit ("once until you finish a Long Rest", "a number of times equal to your Proficiency Bonus")
// into a counter. It reads only a sentence that limits the player's own use of the named trait or feature, and gives
// nothing when unsure: a wrong counter is worse than a missing one. Reviewed counters (resourceGrants) and class
// columns come first; records the reader would read wrongly are excluded or corrected by exact key.
import type { PcCatalogKind, PcCatalogMetadata, PcCatalogResource, PcProgressionTable } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { ABILITY_NAMES } from "./constants.js";
import { isRecord } from "./primitives.js";
import { render5eToolsText } from "./text-renderer.js";

/** A printed trait or feature, with the sentences that are its own (not those of a named entry inside it). */
interface Unit {
  name: string;
  sentences: string[];
}

type Capacity = PcCatalogResource["capacity"];

const ORIGINS = new Set<PcCatalogKind>(["species", "lineage"]);
const READ = new Set<PcCatalogKind>(["species", "lineage", "feat", "classFeature", "subclassFeature", "optionalFeature"]);
// Proficiency bonus by character level, for a proficiency-sized trait that starts later than level one.
const PROFICIENCY = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6];

/** Records whose limit the text states in a way the reader would get wrong, by exact key and printed page. */
const EXCLUDED: Readonly<Record<string, string>> = {
  // PHB p. 115 and XPHB p. 166: the sheet's built-in Arcane Recovery pool.
  "classFeature:arcane recovery|wizard|phb|1|phb": "built-in pool",
  "classFeature:arcane recovery|wizard|xphb|1|xphb": "built-in pool",
  // XPHB p. 51: the reviewed Bardic Inspiration counter, restated under "Number of Uses".
  "classFeature:bardic inspiration|bard|xphb|1|xphb": "reviewed counter",
  // PHB pp. 66-67: the class's reviewed Wild Shape counter, which has no limit from Druid 20.
  "classFeature:wild shape|druid|phb|2|phb": "reviewed counter",
  // DSotDQ p. 36: three benefits with one use each, reviewed in resourceGrants.
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": "reviewed counters",
  // UATheMysticClass: these end the psychic focus until a rest, which is not a use.
  "subclassFeature:psionic surge|mystic|uathemysticclass|awakened|uathemysticclass|6|uathemysticclass": "lost focus",
  "subclassFeature:surge of health|mystic|uathemysticclass|immortal|uathemysticclass|6|uathemysticclass": "lost focus",
  // GGR p. 14: an hour of breathing under water, not a number of uses.
  "species:vedalken|ggr": "time limit",
  // GGR p. 20: Acid Spit is one of the Animal Enhancement options, not every Simic Hybrid's.
  "species:simic hybrid|ggr": "one option of a choice",
  // BGG p. 19: the parent feat prints the count for every strike.
  "feat:strike of the giants; storm|bgg": "parent's counter",
};

// Where the limit sits under a heading that does not name the ability.
const LABELS: Readonly<Record<string, string>> = {
  "classFeature:tireless|ranger|xphb|10|xphb": "Tireless",
  "subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au": "Arcane Shot",
  "feat:strike of the giants|bgg": "Strike of the Giants",
  "feat:arcane safeguard|au": "Arcane Safeguard",
  // TCE pp. 42 and 63: once per rest a bonus action gives one die back; the dice themselves are a reviewed pool.
  "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce": "Regain Psionic Die",
  "subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce": "Regain Psionic Die",
};

// Later subclass features improve the original counter. Keep its key, capacity and rest rules on Update.
const emptyAt = (fromLevel: number): PcCatalogResource["recovery"][number] =>
  ({ on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel });
const FIGHTER_INITIATIVE = new Map([
  ["subclassFeature:fighting spirit|fighter|phb|samurai|xge|3|xge", emptyAt(10)],
  ["subclassFeature:unleash incarnation|fighter|phb|echo knight|egw|3|egw", emptyAt(18)],
  ["subclassFeature:arcane shot|fighter|phb|arcane archer|xge|3|xge", emptyAt(15)],
  ["subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au",
    { on: "initiative", kind: "optional", allowance: "ever-ready-shot", fromLevel: 10 } as const],
]);

const SENTENCE_END = /(?<=[.!?]["')\]]?)\s+(?=["'(]?(?:[A-Z]|\{@))/;

// Spell tags stay, so that a free cast (which spell payments own) can be told from a use of the trait.
function sentencesOf(text: string): string[] {
  return render5eToolsText(text.replace(/[’]/g, "'"), { keepTags: ["spell"] }).split(SENTENCE_END).filter(Boolean);
}

/** The record's own text under its name, then every named entry inside it. Tables and sidebars state no limit. */
function units(name: string | undefined, entries: unknown): Unit[] {
  const found: Unit[] = [];
  const root: Unit = { name: name ?? "", sentences: [] };
  const walk = (value: unknown, unit: Unit): void => {
    if (typeof value === "string") {
      unit.sentences.push(...sentencesOf(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value) walk(child, unit);
      return;
    }
    if (!isRecord(value) || value.type === "table" || value.type === "inset" || value.type === "quote") return;
    let own = unit;
    if (typeof value.name === "string") {
      own = { name: render5eToolsText(value.name).replace(/[.:]$/, ""), sentences: [] };
      found.push(own);
    }
    walk(value.entries ?? value.entry ?? value.items, own);
  };
  walk(entries, root);
  return name === undefined ? found : [root, ...found];
}

const REST = "(?:short or (?:a )?long|long or (?:a )?short|long rest or (?:a )?short|short|long) rest";
const FINISH = `(?:finish|complete|take|start) (?:a |your next )${REST}`;
const USE = "(?:use|do|activate|invoke|transform|take|perform|call|make|unleash|manifest|conjure|create|summon|enter|assume|benefit|gain|regain|reroll|deal|add|teleport|fly|become|shift|change|turn)";

// Sentences that limit the player's own use until a rest. Each subject is "you": another creature's limit never matches.
const ONCE: readonly RegExp[] = [
  new RegExp(`\\byou (?:can't|cannot) ${USE}\\b[^.]*?\\buntil (?:after )?you(?:'ve)? ${FINISH}`, "i"),
  new RegExp(`\\byou (?:can't|cannot) ${USE}\\b[^.]*?\\buntil (?:after )?you(?:'ve)? finish(?:ed)? a ${REST}`, "i"),
  new RegExp(`\\byou must ${FINISH} before (?:you (?:can )?)?${USE}[^.]*?\\bagain`, "i"),
  new RegExp(`\\byou must ${FINISH} before using [^.]*?\\bagain`, "i"),
  new RegExp(`\\byou can (?:use|do) [^.]{0,60}?\\bonce (?:per|between) ${REST}`, "i"),
  new RegExp(`\\byou can (?:use|do) [^.]{0,60}?\\bonce,? and you (?:must ${FINISH}|regain [^.]*?when you ${FINISH})`, "i"),
  new RegExp(`\\byou (?:can't|cannot) ${USE}\\b[^.]*?\\buntil you roll initiative or ${FINISH}`, "i"),
  new RegExp(`\\byou regain the (?:ability to (?:do so|use it)|use of (?:it|this [a-z ]+?)) (?:when|after) you ${FINISH}`, "i"),
];

const NUMBERS: Readonly<Record<string, number>> = { once: 1, twice: 2, thrice: 3, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const ABILITY = Object.values(ABILITY_NAMES).join("|");
const PROFICIENCY_TIMES = /\b(?:number of (?:times|uses)(?: of this [a-z]+)? equal to|equal to the number of times) (?:your )?proficiency bonus\b/i;
const ABILITY_TIMES = new RegExp(
  `\\bnumber of (?:times|uses) equal to (?:your )?(${ABILITY}) modifier(?: ?\\((?:a )?minimum (?:of )?(once|one(?: time| use)?|1)\\))?`, "i");
const FIXED_TIMES = new RegExp(
  "\\byou (?:can (?:use (?:this (?:trait|feature|ability|benefit|reaction|action|property)|it)|do so) (twice|thrice|(?:two|three|four|five|six) times)|have (two|three|four) uses of (?:this|it))\\b", "i");
// A count of uses, not "twice your level" or "three times your speed".
const ANY_TIMES = /\b(?:number of (?:times|uses)\b|(?:two|three|four|five|six) uses\b|(?:twice|thrice|(?:two|three|four|five|six) times)\b(?! (?:your|the|as|that|its|his|her)\b))/i;

// Rolling initiative gives the one use back as well as the rest.
const ON_INITIATIVE = /\buntil you roll initiative\b/i;

const SHORT_REST = /\bshort (?:rest\b|or (?:a )?long rest\b)|\bor (?:a )?short rest\b/i;

// What gives back every spent use of a counter sized above.
const REFILL = new RegExp(
  `\\b(?:(?:regain|recover)(?:s|ing)? (?:all |any )?(?:of )?(?:your |the )?(?:expended |spent )?(?:uses|them)\\b|(?:uses|it)[^.]*?\\b(?:are|is) restored)[^.]*?\\b(?:finish|complete|take)(?:es)? (?:a )?(${REST})`
  + `|\\b(?:finish|complete|take) a (${REST}), (?:and )?you regain (?:all )?(?:your )?(?:expended |spent )?uses`
  + `|\\b(?:number of (?:times|uses))[^.]*?\\b(?:per|between) (${REST})`
  + `|\\b(?:until|before) you (?:finish|complete) a (${REST})`, "i");
const PARTIAL = /\bregain(?:s)? (?:one|1|two|2|a single) (?:of (?:your |the )?)?(?:expended |spent )?(?:use|uses)\b[^.]*\bshort rest\b|\bshort rest\b[^.]*\bregain(?:s)? (?:one|1|two|2|a single) (?:of (?:your |the )?)?(?:expended |spent )?(?:use|uses)\b/i;

// The limit hangs on a day, on a die of rests, or on a level that changes how many uses there are.
const BY_THE_DAY = /\b(?:(?:next|at|until) (?:the next )?(?:dawn|dusk)|per day|\d+ days|seven days|\d*d\d+ (?:long rests|days))\b/i;
const LEVEL_STEP = /\b(?:\d+(?:st|nd|rd|th)[- ]level|level \d+)\b[^.]*?\b(?:(?:twice|thrice|(?:two|three|four|five|six) times)\b(?! (?:your|the|as|that|its|his|her)\b)|(?:two|three|four|five|six) uses\b|additional use\b|one more (?:time|use)\b|an extra use\b)|\b(?:(?:twice|(?:two|three|four|five|six) times)\b(?! (?:your|the|as|that|its|his|her)\b)|(?:two|three|four|five|six) uses\b|additional use\b)[^.]*?\b(?:\d+(?:st|nd|rd|th)[- ]level|level \d+)\b/i;
// "can't use this feature on that creature again" limits the target, not the player's uses.
const ON_A_TARGET = /\b(?:again on|on (?:it|him|her|them|(?:that|the same) (?:creature|target|object)|the attacker)\b[^.]*?\bagain)\b/i;
const CAST = /\bcast(?:s|ing)?\b/i;
const SLOTLESS = /\bwithout (?:expending |using )?(?:a )?(?:spell )?slots?\b|\bwithout (?:expending )?(?:one of your )?spell slots\b/i;
const COUNTED_SPELL = /\bcast(?:s|ing)? [^.]*?\{@spell [^}]*\}[^.]*?\bonce\b(?! (?:per|on) )/i;
// A limit worded on the whole feature, which in a text that casts a named spell free is that cast's.
const WHOLE_FEATURE = /\b(?:do so|the ability to|(?:use|take) (?:this|the) (?:feature|benefit|trait|ability))\b/i;

/** The level an origin trait opens at, from a sentence that grants it there. */
const OPENS = /^(?:When you reach|Starting (?:at|when you reach)|Beginning at|At|Once you reach) (?:character level (\d+)|(\d+)(?:st|nd|rd|th) level)\b/i;

interface Reading {
  capacity: Capacity;
  short: boolean;
  initiative?: boolean;
  sentence: string;
}

/** Which sentences limit a spell cast free. Spell payments own those, so their limit is no counter here. */
function castLimits(sentences: string[]): (index: number) => boolean {
  // Free: without a slot, or a named spell a counted number of times.
  const slotless = sentences.filter(line => CAST.test(line) && (SLOTLESS.test(line) || COUNTED_SPELL.test(line)));
  const named = slotless.some(line => line.includes("{@spell"));
  return index => {
    const line = sentences[index];
    if (CAST.test(line) && (line.includes("{@spell") || SLOTLESS.test(line) || /\b(?:(?:the|this|that|either|each|a) spell\b|cast (?:it|them) in (?:this|that) way\b)/i.test(line))) {
      return slotless.length > 0 || /\bonce you cast\b/i.test(line);
    }
    // "Once you modify the spell, you can't do so again" limits the modification, not the free cast beside it.
    return WHOLE_FEATURE.test(line) && !/\bmodify\b/i.test(line) && (named || (slotless.length > 0 && /\bdo so\b|\bthe ability to\b/i.test(line)));
  };
}

/** One unit's counter, a reason it was declined, or nothing when its text limits no use. */
function read(unit: Unit): Reading | string | undefined {
  const { sentences } = unit;
  const spellCasts = castLimits(sentences);
  const stating = (pattern: RegExp) => sentences.findIndex((sentence, index) => !spellCasts(index) && pattern.test(sentence));
  const limited = sentences.flatMap((sentence, index) => ONCE.some(pattern => pattern.test(sentence)) ? [index] : []);
  const limits = limited.filter(index => !spellCasts(index));
  const proficiency = stating(PROFICIENCY_TIMES);
  const ability = stating(ABILITY_TIMES);
  const fixed = stating(FIXED_TIMES);
  const sized = [proficiency, ability, fixed].filter(index => index >= 0);
  const stated = sized.length ? sized : limits;
  if (!stated.length) {
    if (limited.length || sentences.some(line => PROFICIENCY_TIMES.test(line) || ABILITY_TIMES.test(line))) return "free spell cast";
    return sentences.some(sentence => new RegExp(REST, "i").test(sentence) && /\b(?:can't|cannot|must|expended uses|number of times)\b/i.test(sentence))
      ? "unread wording" : undefined;
  }
  const at = stated[0];
  const sentence = sentences[at];
  if (BY_THE_DAY.test(sentence)) return "day or dawn limit";
  if (sentences.some(line => LEVEL_STEP.test(line))) return "uses change with level";
  if (sentences.some(line => PARTIAL.test(line))) return "partial recovery";
  if (sized.length > 1) return "two sized limits";
  if (!sized.length) {
    if (ON_A_TARGET.test(sentence)) return "limit on a target";
    if (ANY_TIMES.test(sentences.join(" "))) return "count not read";
    // Two limit sentences that do not share one rest are two abilities.
    const short = limits.map(index => SHORT_REST.test(sentences[index]));
    if (short.some(value => value !== short[0])) return "two limits";
    return { capacity: { kind: "fixed", amount: 1 }, short: short[0], initiative: ON_INITIATIVE.test(sentence), sentence };
  }

  // The refill is read from the sizing sentence or one that follows it.
  const refill = sentences.slice(at).map(line => REFILL.exec(line)).find(Boolean);
  const rest = refill?.slice(1).find(Boolean);
  if (!rest) return "no refill read";
  let capacity: Capacity;
  if (at === proficiency) capacity = { kind: "formula", by: "proficiency", factor: 1 };
  else if (at === ability) {
    const [, name, minimum] = ABILITY_TIMES.exec(sentence)!;
    const code = Object.entries(ABILITY_NAMES).find(([, full]) => full.toLowerCase() === name.toLowerCase())![0] as PcAbility;
    capacity = { kind: "formula", by: "proficiency", factor: 0, ability: code, ...(minimum ? { minimum: 1 } : {}) };
  } else {
    const [, times, uses] = FIXED_TIMES.exec(sentence)!;
    capacity = { kind: "fixed", amount: NUMBERS[(times ?? uses).split(" ")[0].toLowerCase()] };
  }
  return { capacity, short: /short/i.test(rest), sentence };
}

/** The level the unit opens at, or nothing when it is there from the start. */
function opensAt({ sentences: [first = ""] }: Unit): number | undefined {
  // Only the trait's first sentence opens it: a later "At 5th level" upgrades what is already there.
  const match = OPENS.exec(first);
  const level = Number(match?.[1] ?? match?.[2]);
  return level > 1 && level <= PROFICIENCY.length ? level : undefined;
}

/** An origin's trait that opens later counts by character level, from nothing before it. */
function fromLevel(capacity: Capacity, level: number): Capacity | string {
  const sizes: PcProgressionTable | undefined = capacity.kind === "fixed" ? PROFICIENCY.map(() => capacity.amount)
    : capacity.kind === "formula" && capacity.by === "proficiency" && capacity.factor === 1 && !capacity.ability ? PROFICIENCY : undefined;
  if (!sizes) return "later trait with an unsupported size";
  const table = sizes.map((size, index) => index + 1 < level ? 0 : size);
  return { kind: "table", by: "characterLevel", table: capacity.kind === "fixed" ? table.slice(0, level) : table };
}

export interface PrintedUse {
  resource: PcCatalogResource;
  sentence: string;
}

export interface PrintedUseRecord {
  key: string;
  kind: PcCatalogKind;
  name: string;
  entries: unknown;
}

/** The counters the record's text states, in print order. `declined` hears each limit that stays manual. */
export function readPrintedUses(record: PrintedUseRecord, declined: (label: string, reason: string) => void = () => {}): PrintedUse[] {
  if (!READ.has(record.kind) || Object.hasOwn(EXCLUDED, record.key)) return [];
  const origin = ORIGINS.has(record.kind);
  const found: PrintedUse[] = [];
  for (const unit of units(origin ? undefined : record.name, record.entries)) {
    const reading = read(unit);
    if (reading === undefined) continue;
    if (typeof reading === "string") {
      declined(unit.name, reading);
      continue;
    }
    let { capacity } = reading;
    const level = origin ? opensAt(unit) : undefined;
    if (level !== undefined) {
      const sized = fromLevel(capacity, level);
      if (typeof sized === "string") {
        declined(unit.name, sized);
        continue;
      }
      capacity = sized;
    }
    // A lineage repeats its species' trait under its own name ("Shifting (Wildhunt)"): the same name keeps one pool.
    const name = record.kind === "lineage" ? unit.name.replace(/ \([^)]*\)$/, "") : unit.name;
    const label = (Object.hasOwn(LABELS, record.key) ? LABELS[record.key] : name).slice(0, PC_CATALOG_LIMITS.name);
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 56).replace(/-$/, "");
    if (!key) continue;
    if (found.some(use => use.resource.key === key)) {
      declined(unit.name, "second limit under one name");
      continue;
    }
    found.push({
      sentence: reading.sentence,
      resource: {
        key, label, capacity,
        recovery: [
          ...(reading.short ? [{ on: "short", kind: "all" } as const] : []),
          { on: "long", kind: "all" },
          ...(reading.initiative ? [{ on: "initiative", kind: "fixed", amount: 1 } as const] : []),
        ],
      },
    });
  }
  return found;
}

/** Adds the record's printed counters beside the reviewed ones, which win under the same key. */
export function printedUses(record: PrintedUseRecord, metadata: PcCatalogMetadata): void {
  const reviewed = metadata.resources ?? [];
  const added = readPrintedUses(record).map(use => use.resource).filter(resource => !reviewed.some(entry => entry.key === resource.key));
  const initiative = FIGHTER_INITIATIVE.get(record.key);
  if (initiative && added.length === 1) added[0].recovery.push(initiative);
  if (added.length) metadata.resources = [...reviewed, ...added];
}
