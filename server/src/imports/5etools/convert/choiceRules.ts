import type { PcCatalogImportRow } from "./pc-catalog-converter.js";

/**
 * Options whose printed text lets them be taken again (C6c-2, D2). A duplicate of any other option is marked
 * "Already taken" where it is offered; a duplicate of these is judged by what it is aimed at (the cantrip, feat, list,
 * school or damage type), never by the option itself. Reviewed against each printed text, page in the comment.
 */
export const REPEATABLE_OPTIONS: ReadonlySet<string> = new Set([
  "feat:ability score improvement|xphb", // XPHB p202
  "feat:boon of magic school mastery|au", // AU p33, a different school
  "feat:elemental adept|phb", // PHB p166, a different damage type
  "feat:elemental adept|xphb", // XPHB p203, a different damage type
  "feat:magic initiate|xphb", // XPHB p201, a different spell list
  "feat:skilled|xphb", // XPHB p201
  "optionalFeature:agonizing blast|xphb", // XPHB p155, a different cantrip
  "optionalFeature:eldritch spear|xphb", // XPHB p155, a different cantrip
  "optionalFeature:lessons of the first ones|xphb", // XPHB p156, a different Origin feat
  "optionalFeature:repelling blast|xphb", // XPHB p157, a different cantrip
  "optionalFeature:replicate magic item|tce", // TCE p22, a different item
]);

/** Records whose packages are asked once each: AU p33 wants a different school every time. */
const DISTINCT_PACKAGES: ReadonlySet<string> = new Set(["feat:boon of magic school mastery|au"]);

type Allowance = NonNullable<PcCatalogImportRow["content"]["choices"][number]["allowances"]>[number];
/** `on`: a choice key, an option family the choice offers, `spell` for every spell choice of the record, or the `list` of its questions. */
type Rule = Allowance & { on: string };

// What a saved answer may be exchanged for and when, in our words (C6c-3, D1, D4). The sheet shows the line beside the
// choice and enforces nothing: editing the answer is the exchange. A line with a `feature` belongs to an optional rule and
// shows once the character holds that feature.
const rule = (on: string, text: string, feature?: string): Rule => ({ on, text, ...(feature ? { feature } : {}) });
const invocations = (name: string) => rule("EI",
  `When you gain ${name} level, you can replace one invocation with another you qualify for. Not one that another of yours requires.`);
const metamagic = (name: string) => rule("MM", `When you gain ${name} level, you can replace one Metamagic option with one you don't have.`);
const style = (name: string) => rule("FS", `When you gain ${name} level, you can replace this feat with another Fighting Style feat.`);
const martialStyle = (family: string) => rule(family,
  "Optional rule: at an Ability Score Improvement level, you can replace this fighting style with another of your class.", "Martial Versatility");
const maneuvers = [
  rule("MV:B", "When you learn new maneuvers, you can also replace one you know."),
  rule("MV:B", "Optional rule: at an Ability Score Improvement level, you can replace one maneuver.", "Martial Versatility"),
];
const runes = [rule("RN", "When you gain a Fighter level, you can replace one rune with a different one.")];
const magicInitiate = [rule("spell",
  "When you gain a level, you can replace one of the spells you chose for this feat with another of its level from the same list.")];
const disciplines = [rule("ED", "When you learn a new discipline, you can also replace one you know.")];

/**
 * Lineages whose cantrip is printed as the one you know, and may be exchanged after a Long Rest (LFL, WoW p76, XPHB p189):
 * the question starts on it. A pick the player changed or saved stays.
 */
const STARTING_CANTRIPS: ReadonlyMap<string, readonly [name: string, list: string]> = new Map([
  ["lineage:elf; lorwyn lineage|elf|lfl|lfl", ["Thorn Whip", "Druid"]],
  ["lineage:elf; blood elf lineage|elf|wow|wow", ["Prestidigitation", "Wizard"]],
  ["lineage:elf; high elf lineage|elf|wow|wow", ["Prestidigitation", "Wizard"]],
  ["lineage:elf; high elf lineage|elf|xphb|xphb", ["Prestidigitation", "Wizard"]],
]);

/** XGE p10, XPHB p153 and p91, PHB pp. 73, 80, 105, TCE pp. 41, 44, 65, 70, 79, 80, AU pp. 9, 31, XPHB pp. 141, 209, 210, RHW p33, WoW pp. 29, 65. */
export const CHOICE_ALLOWANCES: ReadonlyMap<string, readonly Rule[]> = new Map<string, readonly Rule[]>([
  ...[...STARTING_CANTRIPS].map(([key, [, list]]) => [key, [rule("spell",
    `Whenever you finish a Long Rest, you can replace this cantrip with another ${list} cantrip.`)]] as const),
  // TCE pp. 52 and 57.
  ["optionalFeature:blessed warrior|tce", [rule("spell", "When you gain a Paladin level, you can replace one of these cantrips with another Cleric cantrip.")]],
  ["optionalFeature:druidic warrior|tce", [rule("spell", "When you gain a Ranger level, you can replace one of these cantrips with another Druid cantrip.")]],
  // XPHB pp. 110, 120 and 201: the feats own the questions. The 2014 Magic Initiate prints no exchange.
  ["feat:blessed warrior|xphb", [rule("spell", "When you gain a Paladin level, you can replace one of these cantrips with another Cleric cantrip.")]],
  ["feat:druidic warrior|xphb", [rule("spell", "When you gain a Ranger level, you can replace one of these cantrips with another Druid cantrip.")]],
  ...["cleric", "druid", "wizard"].map(list => [`feat:magic initiate; ${list}|xphb`, magicInitiate] as const),
  // AU p. 33 and WoW p. 18.
  ["feat:arcane warrior|au", [rule("spell", "When you gain a level, you can replace one of these cantrips with another Wizard cantrip.")]],
  ["feat:void warrior|wow", [rule("spell", "When you gain a Ranger level, you can replace one of these cantrips with another Warlock cantrip.")]],
  // AU pp. 8 and 9: Student of Arcana's cantrips and Magical Mastery's spells are asked by the subclass.
  ["subclass:arcana|cleric|xphb|au", [
    rule("spells-1-known-3-1", "When you gain a Cleric level, you can replace one of these cantrips with another Wizard cantrip."),
    ...[1, 2, 3, 4].map(at => rule(`spells-1-prepared-17-${at}`,
      "When you gain a Cleric level, you can replace one Magical Mastery spell with another Wizard spell of its level.")),
  ]],
  // PHB p. 112 and XPHB p. 167.
  ["classFeature:spell mastery|wizard|phb|18|phb", [rule("spell",
    "After 8 hours of study, you can replace these spells with others of the same levels.")]],
  ["classFeature:spell mastery|wizard|xphb|18|xphb", [rule("spell",
    "When you finish a Long Rest, you can replace one of these spells with another of its level from your spellbook.")]],
  // FRHoF p. 19.
  ["subclassFeature:knightly envoy|fighter|xphb|banneret|frhof|3|frhof", [rule("language-1",
    "When you finish a Long Rest, you can replace this language with one you heard, saw signed or read in the past day.")]],
  ["class:artificer|tce", [rule("AI", "When you gain an Artificer level, you can replace one infusion you learned with a new one.")]],
  // EFA p. 8, and p. 16 for the Armorer's own plan.
  ["classFeature:replicate magic item|artificer|efa|2|efa", [rule("item-plan",
    "When you gain an Artificer level, you can replace one of your plans with a new one you qualify for.")]],
  ["subclassFeature:improved armorer|artificer|efa|armorer|efa|9|efa", [rule("item-plan",
    "When you gain an Artificer level, you can replace one of your plans. This one only with another Armor plan.")]],
  // UA p. 1 (psionics): disciplines only, the talents print no swap.
  ["class:mystic|uathemysticclass", [rule("PSI:D", "When you gain a Mystic level, you can replace one discipline you know with a different one.")]],
  // UA p. 8.
  ["subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass", [rule("spell",
    "Whenever you gain a Mystic level, you can replace one of these spells with a different Wizard spell of level 1 to 3.")]],
  ["subclassFeature:storm aura|barbarian|phb|storm herald|xge|3|xge", [rule("options-4",
    "When you gain a Barbarian level, you can change your environment.")]],
  // XPHB p. 69 and FRHoF p. 22: exchanges of their own, beside the class's.
  ["subclass:lore|bard|xphb|xphb", [rule("spell", "When you gain a Bard level, you can replace one of these spells with another from the same lists.")]],
  ["subclass:moon|bard|xphb|frhof", [rule("spell", "When you gain a Bard level, you can replace this cantrip with another Druid cantrip.")]],
  ["class:warlock|xphb", [invocations("a Warlock")]],
  ["class:warlock|wow", [invocations("a Warlock")]],
  ["class:warlock|phb", [
    rule("EI", "When you gain a Warlock level, you can replace one invocation with another you could learn at that level."),
    rule("PB", "Optional rule: at an Ability Score Improvement level, you can change your Pact Boon, then replace any invocation you no longer qualify for.", "Eldritch Versatility"),
  ]],
  ["class:sorcerer|xphb", [metamagic("a Sorcerer")]],
  ["class:evoker|wow", [metamagic("an Evoker")]],
  ["class:sorcerer|phb", [rule("MM",
    "Optional rule: at an Ability Score Improvement level, you can replace one Metamagic option or one Sorcerer cantrip.", "Sorcerous Versatility")]],
  ["class:fighter|xphb", [style("a Fighter")]],
  ["class:warrior|wow", [style("a Warrior")]],
  ["class:fighter|phb", [martialStyle("FS:F")]],
  ["class:paladin|phb", [martialStyle("FS:P")]],
  ["class:ranger|phb", [martialStyle("FS:R")]],
  ["subclass:battle master|fighter|phb|phb", maneuvers],
  ["subclass:battle master|fighter|xphb|phb", maneuvers],
  ["subclass:battle master|fighter|xphb|xphb", [maneuvers[0]]],
  ["subclass:battle master|warrior|wow|wow", [maneuvers[0]]],
  // PHB p. 72: the second style is one "from the Fighting Style class feature", so TCE p. 41 covers it.
  ["subclass:champion|fighter|phb|phb", [martialStyle("FS:F")]],
  ["subclass:champion|fighter|xphb|phb", [martialStyle("FS:F")]],
  ["subclass:rune knight|fighter|phb|tce", runes],
  ["subclass:rune knight|fighter|xphb|tce", runes],
  ["subclass:arcane archer|fighter|xphb|au", [rule("AS", "When you learn a new Arcane Shot option, you can also replace one you know.")]],
  ["subclass:four elements|monk|phb|phb", disciplines],
  ["subclass:four elements|monk|xphb|phb", disciplines],
  ["feat:boon of energy resistance|xphb", [rule("resist-1", "When you finish a Long Rest, you can change these damage types.")]],
  ["feat:echoing soul|rhw", [rule("expertise-1", "When you finish a Long Rest, you can change this Expertise.")]],
  ["feat:eldritch adept|tce", [rule("EI", "When you gain a level, you can replace this invocation with another Warlock one.")]],
  ["feat:fighting initiate|tce", [rule("FS:F",
    "At an Ability Score Improvement level, you can replace this style with another Fighter style you don't have.")]],
  ["feat:metamagic adept|tce", [rule("MM", "At an Ability Score Improvement level, you can replace one of these options with another Sorcerer one.")]],
  ["feat:magic connoisseur|au", [rule("spell", "When you gain a level, you can replace one of these spells with one of the same level from your list.")]],
  ["feat:rune shaper|bgg", [rule("spell", "When you gain a level, you can replace one of these runes with another one from the Rune Spells table.")]],
  ["feat:weapon master|xphb", [rule("weapon-mastery", "When you finish a Long Rest, you can change the kind of weapon.")]],
]);

/** Puts the reviewed repeat flag, distinct packages and exchange lines on a converted record. */
export function applyChoiceRules({ key, content }: PcCatalogImportRow): void {
  if (REPEATABLE_OPTIONS.has(key)) content.metadata.repeatable = true;
  const starting = STARTING_CANTRIPS.get(key)?.[0];
  if (starting) for (const choice of content.choices) if (choice.kind === "spell" && choice.filter.levels?.join() === "0") choice.startsAs = { name: starting, source: "XPHB" };
  if (DISTINCT_PACKAGES.has(key)) {
    for (const group of content.metadata.groups ?? []) if (group.id === "spell-package") group.distinct = true;
  }
  for (const { on, ...allowance } of CHOICE_ALLOWANCES.get(key) ?? []) {
    for (const choice of content.choices) {
      const offers = choice.key === on || (on === "spell" && choice.kind === "spell")
        || ((choice.kind === "optionalFeature" || choice.kind === "feat") && choice.filter.families.includes(on));
      if (offers) (choice.allowances ??= []).push(allowance);
    }
    for (const group of content.metadata.groups ?? []) if (group.list === on) (group.allowances ??= []).push(allowance);
  }
}
