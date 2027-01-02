import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";
import { castsAtWill } from "./spellPayments.js";

// The reviewed spell payments against the pinned 5etools records themselves, so a key that matches no record, or a
// payment that is not the printed one, fails. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it. Expected values are read from each record's printed text.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(): PcCatalogImportRow[] {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  return buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true })).rows;
}

/** One line per levelled spell grant: its name or choice key, how a free use is counted, and whether slots pay. */
function payments(row: PcCatalogImportRow): string[] {
  const { metadata, choices } = row.content;
  const grants = [
    ...(metadata.spellSuggestions ?? []).map(grant => ({ ...grant, name: grant.name.replace(/\|.*/, "") })),
    ...choices.flatMap(choice => choice.kind === "spell" ? [{ name: "choice", ...choice }] : []),
  ];
  return grants.flatMap(({ name, level, mode, spellGrant }) => {
    if (!spellGrant || mode === "expanded") return [];
    const { daily, terms, withSlot } = spellGrant;
    // A known spell is only here for how it is cast beyond the ordinary slot.
    if (mode === "known" && !daily && !terms && withSlot === undefined) return [];
    const free = daily ? `daily ${daily.uses}${daily.per === "spell" ? " each" : ""}${daily.recovery === "short" ? ", short rest" : ""}`
      : terms?.kind === "limited" ? `${terms.capacity.kind === "fixed" ? terms.capacity.uses : terms.capacity.kind === "ability" ? terms.capacity.ability : "pb"} ${terms.recovery}${terms.per === "spell" ? " each" : " shared"}`
      : terms?.kind ?? "no free use";
    const slot = withSlot === undefined ? "slot unset" : withSlot ? "slot" : "no slot";
    return [`${name}@${level ?? "_"}: ${free}, ${slot}`];
  });
}

/** AU: the Adept feats' table spells, always prepared and so cast with slots. */
const ADEPTS: Record<string, string[]> = {
  abjuration: ["shield", "lesser restoration", "protection from energy", "banishment", "mass cure wounds"],
  conjuration: ["entangle", "misty step", "conjure animals", "dimension door", "conjure elemental"],
  divination: ["detect evil and good", "mind spike", "clairvoyance", "divination", "scrying"],
  enchantment: ["dissonant whispers", "enthrall", "hold person", "dominate beast", "modify memory"],
  evocation: ["chromatic orb", "shatter", "fireball", "vitriolic sphere", "wall of force"],
  illusion: ["silent image", "phantasmal force", "major image", "hallucinatory terrain", "seeming"],
  necromancy: ["inflict wounds", "ray of enfeeblement", "vampiric touch", "blight", "raise dead"],
  transmutation: ["jump", "spider climb", "slow", "polymorph", "animate objects"],
};
const FATHOMLESS = ["Evard's black tentacles@10: daily 1, slot"];

/** A record that prints slots beside its free use, or for a prepared spell. */
const SLOTS: Record<string, string[]> = {
  "lineage:elf; drow lineage|elf|xphb|xphb": ["faerie fire@3: daily 1, slot", "darkness@5: daily 1, slot"],
  "species:deep gnome|mpmm": ["disguise self@3: daily 1, slot", "nondetection@5: daily 1, slot"],
  "species:yuan-ti|mpmm": ["animal friendship@1: atWill, no slot", "suggestion@3: daily 1, slot"],
  "feat:telepathic|tce": ["detect thoughts@_: daily 1, slot"],
  "feat:telepathic|xphb": ["detect thoughts@_: daily 1, slot"],
  "feat:emerald enclave fledgling|frhof": ["speak with animals@_: no free use, slot"],
  "feat:magic connoisseur|au": Array<string>(6).fill("choice@_: daily 1 each, slot"),
  "optionalFeature:pact of the tome|xphb": ["choice@_: no free use, slot"],
  "class:death knight|wow": ["rune strike@2: daily 1, slot", "find steed@5: daily 1, slot"],
  "subclass:spirits|bard|xphb|rhw": ["spirit guardians@6: daily 1 each, slot"],
  "subclass:psi warrior|fighter|xphb|xphb": ["telekinesis@18: daily 1, slot"],
  "feat:ritual caster|xphb": [1, 5, 9, 13, 17].map(level => `choice@${level}: no free use, slot`),
  "subclass:fathomless|warlock|phb|tce": FATHOMLESS,
  "subclass:fathomless|warlock|xphb|tce": FATHOMLESS,
  // Each school's Rote Casting spell and its Signature Arcanum.
  "feat:boon of magic school mastery|au": Array.from({ length: 8 }, () => ["choice@_: atWill, slot", "choice@_: 1 long each, slot"]).flat(),
  ...Object.fromEntries(Object.entries(ADEPTS).map(([school, spells]) =>
    [`feat:${school} adept|au`, spells.map((spell, index) => `${spell}@${index + 1}: no free use, slot`)])),
};

/** A record that prints none keeps the free use alone. */
const NO_SLOTS: Record<string, string[]> = {
  "species:tiefling|phb": ["hellish rebuke@3: daily 1, no slot", "darkness@5: daily 1, no slot"],
  "species:yuan-ti pureblood|vgm": ["animal friendship@1: atWill, no slot", "suggestion@3: daily 1, no slot"],
  "subclass:psi warrior|fighter|phb|tce": ["telekinesis@18: daily 1, no slot"],
};

/** PHB pp. 110-111: "once using a warlock spell slot. You can't do so again until you finish a long rest." */
const PACT_SLOT: Record<string, string> = {
  "bewitching whispers": "compulsion", "dreadful word": "confusion", "minions of chaos": "conjure elemental", "mire the mind": "slow",
  "sculptor of flesh": "polymorph", "sign of ill omen": "bestow curse", "thief of five fates": "bane",
};

/** PHB pp. 76, 80 and 81. Disciplines without a higher prerequisite are first available at Monk 3. */
const SHADOW_ARTS = ["darkness", "darkvision", "pass without trace", "silence"].map(spell => `${spell}@3: 2 ki-points`);
const KI: Record<string, string[]> = {
  "subclass:shadow|monk|phb|phb": SHADOW_ARTS,
  "subclass:shadow|monk|xphb|phb": SHADOW_ARTS,
  "subclass:sun soul|monk|xphb|xge": ["burning hands@6: 2 ki-points"],
  "subclass:sun soul|monk|phb|xge": ["burning hands@6: 2 ki-points"],
  "classFeature:empty body|monk|phb|18|phb": ["astral projection@18: 8 ki-points"],
  ...Object.fromEntries(Object.entries({
    "breath of winter": "cone of cold@17: 6", "clench of the north wind": "hold person@6: 3", "eternal mountain defense": "stoneskin@17: 5",
    "fist of four thunders": "thunderwave@3: 2", "flames of the phoenix": "fireball@11: 4", "gong of the summit": "shatter@6: 3",
    "mist stance": "gaseous form@11: 4", "ride the wind": "fly@11: 4", "river of hungry flame": "wall of fire@17: 5",
    "rush of the gale spirits": "gust of wind@3: 2", "sweeping cinder strike": "burning hands@3: 2", "wave of rolling earth": "wall of stone@17: 6",
  }).map(([name, cost]) => [`optionalFeature:${name}|phb`, [`${cost} ki-points`]])),
};

const ONCE = "1 long each";
const free = (name: string, level: number | "_", slot: boolean, uses = ONCE) =>
  `${name}@${level}: ${uses}, ${slot ? "slot" : "no slot"}`;
const PALADIN = [free("divine smite", 2, true), free("find steed", 5, true)];
// Each Mystic Arcanum is a pick of its own, cast once per long rest and never with a slot.
const WARLOCK = [free("contact other plane", 9, true), ...[11, 13, 15, 17].map(level => `choice@${level}: 1 long shared, no slot`)];
const MAP = [free("guiding bolt", 3, true, "wis long each")];
const TCE_MAP = [free("guiding bolt", 2, true, "pb long each")];
const REAGENTS = [free("lesser restoration", 9, false, "int long each")];

/** Every free cast the record prints and upstream leaves out, with whether slots also pay for that grant. */
const FREE_CASTS: Record<string, string[]> = {
  "class:paladin|xphb": PALADIN,
  "class:paladin|wow": PALADIN,
  "class:warlock|xphb": WARLOCK,
  "class:warlock|wow": WARLOCK,
  "subclass:stars|druid|phb|tce": TCE_MAP,
  "subclass:stars|druid|xphb|tce": TCE_MAP,
  "subclass:stars|druid|xphb|xphb": MAP,
  "subclass:stars|druid|wow|wow": MAP,
  "subclass:cartographer|artificer|efa|efa": [free("faerie fire", 3, true, "int long each")],
  "subclass:illusionist|wizard|xphb|xphb": [free("summon beast", 6, true), free("summon fey", 6, true)],
  "subclass:necromancer|wizard|xphb|au": [free("animate dead", 6, true)],
  "subclass:transmuter|wizard|xphb|au": [free("alter self", 3, true), free("polymorph", 10, true)],
  "subclass:fey wanderer|ranger|xphb|xphb": [free("summon fey", 11, false)],
  "subclass:draconic|sorcerer|xphb|xphb": [free("summon dragon", 18, false)],
  "subclass:draconic|evoker|wow|wow": Array<string>(3).fill(free("summon dragon", 18, false)),
  "subclass:alchemist|artificer|tce|tce": REAGENTS,
  "subclass:alchemist|artificer|efa|tce": REAGENTS,
  "feat:boon of revelry|frhof": [free("otto's irresistible dance", "_", true)],
  "feat:treacherous allure|abh": [free("charm person", "_", true)],
  "feat:vampire touched|abh": [free("spider climb", "_", true), free("choice", "_", true)],
  "feat:mark of detection|efa": ["see invisibility@3: daily 1, slot", "detect magic@_: daily 1, slot", free("detect poison and disease", "_", true)],
  "species:aarakocra|mpmm": [free("gust of wind", 3, true)],
  "species:firbolg|mpmm": [free("detect magic", 1, true), free("disguise self", 1, true)],
  "species:gnome (deep)|dmg": ["nondetection@1: atWill, no slot", ...["blindness/deafness", "blur", "disguise self"].map(name => free(name, 1, false))],
  "species:hexblood|vrgr": [free("disguise self", 1, true), free("hex", 1, true)],
  "lineage:air|genasi|eepc|eepc": [free("levitate", 1, false)],
  "lineage:earth|genasi|eepc|eepc": [free("pass without trace", 1, false)],
  "lineage:mark of warding|dwarf|phb|erlw": [free("alarm", 1, false), free("mage armor", 1, false), free("arcane lock", 3, false)],
  "lineage:variant; mark of storm|half-elf|phb|erlw": [free("gust of wind", 3, false)],
  "lineage:mark of handling|human|phb|erlw": [free("animal friendship", 1, false, "1 short each"), free("speak with animals", 1, false, "1 short each")],
  "lineage:mark of scribing|gnome|phb|erlw": [free("comprehend languages", 1, false, "1 short each"), "magic mouth@3: daily 1, no slot"],
  "lineage:eladrin|elf|phb|dmg": [free("misty step", 1, false, "1 short each")],
  "lineage:mammon|tiefling|phb|mtf": ["tenser's floating disk@3: daily 1, short rest, no slot", "arcane lock@5: daily 1, no slot"],
  "subclass:fey wanderer|ranger|phb|tce": [free("summon fey", 11, true)],
  "subclass:fey wanderer|ranger|xphb|tce": [free("summon fey", 11, true)],
  "classFeature:primal awareness|ranger|phb|3|tce": [
    free("speak with animals", 3, true), free("beast sense", 5, true), free("speak with plants", 9, true),
    free("locate creature", 13, true), free("commune with nature", 17, true),
  ],
  "subclassFeature:superior atlas|artificer|efa|cartographer|efa|15|efa": [free("find the path", 15, false)],
  "subclassFeature:refined reanimation|artificer|efa|reanimator|rhw|15|rhw": [free("raise dead", 15, false)],
  "subclassFeature:chemical mastery|artificer|tce|alchemist|tce|15|tce": [free("greater restoration", 15, false), free("heal", 15, false)],
  "lineage:variant; mark of detection|half-elf|phb|erlw": [
    free("detect magic", 1, false), free("detect poison and disease", 1, false), "see invisibility@3: daily 1, no slot",
  ],
  "lineage:variant; mark of finding|half-orc|phb|erlw": [free("hunter's mark", 1, false), "locate object@3: daily 1, no slot"],
  "lineage:variant; mark of finding|human|phb|erlw": [free("hunter's mark", 1, false), "locate object@3: daily 1, no slot"],
  "lineage:mark of healing|halfling|phb|erlw": [free("cure wounds", 1, false), "lesser restoration@3: daily 1, no slot"],
  "lineage:mark of hospitality|halfling|phb|erlw": [free("purify food and drink", 1, false), free("unseen servant", 1, false)],
  "lineage:mark of making|human|phb|erlw": [free("magic weapon", 1, false)],
  "lineage:mark of passage|human|phb|erlw": [free("misty step", 1, false)],
  "lineage:mark of sentinel|human|phb|erlw": [free("shield", 1, false)],
  "species:firbolg|vgm": [free("detect magic", 1, false, "1 short each"), free("disguise self", 1, false, "1 short each")],
  "feat:aberrant dragonmark|erlw": [free("choice", "_", false, "1 short each")],
  "feat:servo crafting|psk": [free("find familiar", "_", false, "ritual")],
  "optionalFeature:pact of the chain|phb": [free("find familiar", "_", false, "ritual")],
};

/** Every grant whose record prints a cast without a limit. The 2014 and 2024 invocations share the spell. */
const AT_WILL: Record<string, string> = {
  ...Object.fromEntries(Object.entries({
    "armor of shadows": "mage armor", "ascendant step": "levitate", "fiendish vigor": "false life", "mask of many faces": "disguise self",
    "master of myriad forms": "alter self", "misty visions": "silent image", "otherworldly leap": "jump",
    "visions of distant realms": "arcane eye", "whispers of the grave": "speak with dead",
  }).flatMap(([name, spell]) => ["phb", "xphb"].map(source => [`optionalFeature:${name}|${source}`, `${spell}@_`]))),
  "optionalFeature:beast speech|phb": "speak with animals@_",
  "optionalFeature:eldritch sight|phb": "detect magic@_",
  // The Long Rest it prints is per creature.
  "optionalFeature:chains of carceri|phb": "hold monster@_",
  "optionalFeature:far scribe|tce": "sending@_",
  "optionalFeature:one with shadows|xphb": "invisibility@_",
  "optionalFeature:shroud of shadow|xge": "invisibility@_",
  "feat:drow high magic|xge": "detect magic@_",
  "feat:svirfneblin magic|mtf": "nondetection@_",
  "species:gnome (deep)|dmg": "nondetection@1",
  "species:yuan-ti|mpmm": "animal friendship@1",
  "species:yuan-ti pureblood|vgm": "animal friendship@1",
  "subclassFeature:thousand forms|druid|phb|moon|phb|14|phb": "alter self@14",
  "subclassFeature:bewitching magic|warlock|xphb|archfey|xphb|14|xphb": "misty step@14",
  // While the mantle stands, which is what has the Long Rest use.
  "subclass:glamour|bard|phb|xge": "command@6",
  "subclass:glamour|bard|xphb|xge": "command@6",
  "subclass:glamour|bard|xphb|xphb": "command@6",
};

/**
 * What each caster's own spellcasting text lets it change, and when (C9-1). Read from the printed text of each
 * edition. `@5`: the sentence a later feature of the class adds (Memorize Spell, XPHB p. 167).
 */
const LONG = "After a Long Rest, change any prepared spells.";
const LONG_ONE = "After a Long Rest, replace one prepared spell.";
const both = (name: string) => `When you gain ${name} level, you can replace one cantrip and one prepared spell.`;
const known = (name: string, spell: string) => `When you gain ${name} level, you can replace one ${spell} you know.`;
const limited = (name: string) => `When you gain ${name} level, you can replace one Wizard spell you know, keeping its school limit.`;
const cantripToo = (name: string) => `${LONG} When you gain ${name} level, you can replace one cantrip.`;
const WIZARD = ["After a Long Rest, change any prepared spells and one cantrip.", "@5 After a Short Rest, change one prepared spell."];
const CHANGES: Record<string, string[]> = {
  "class:artificer|tce": [cantripToo("an Artificer")],
  "class:artificer|efa": ["After a Long Rest, change any prepared spells and one cantrip."],
  "class:bard|phb": [known("a Bard", "Bard spell")],
  "class:bard|xphb": [both("a Bard")],
  "class:cleric|phb": [LONG],
  "class:cleric|xphb": [cantripToo("a Cleric")],
  "class:death knight|wow": [LONG_ONE],
  "class:demon hunter|wow": [LONG_ONE],
  "class:druid|phb": [LONG],
  "class:druid|xphb": [cantripToo("a Druid")],
  "class:druid|wow": [cantripToo("a Druid")],
  "class:evoker|wow": [both("an Evoker")],
  "subclass:eldritch knight|fighter|phb|phb": [limited("a Fighter")],
  "subclass:eldritch knight|fighter|xphb|phb": [limited("a Fighter")],
  "subclass:eldritch knight|fighter|xphb|xphb": [both("a Fighter")],
  "class:hunter|wow": [LONG_ONE],
  "class:mage|wow": WIZARD,
  "subclass:mystic arts|monk|xphb|au": [both("a Monk")],
  "class:paladin|phb": [LONG],
  "class:paladin|xphb": [LONG_ONE],
  "class:paladin|wow": [LONG_ONE],
  "class:priest|wow": [cantripToo("a Priest")],
  "class:ranger|phb": [known("a Ranger", "Ranger spell")],
  "class:ranger|xphb": [LONG_ONE],
  "subclass:arcane trickster|rogue|phb|phb": [limited("a Rogue")],
  "subclass:arcane trickster|rogue|xphb|phb": [limited("a Rogue")],
  "subclass:arcane trickster|rogue|xphb|xphb": ["When you gain a Rogue level, you can replace one cantrip other than Mage Hand and one prepared spell."],
  "class:spellcaster sidekick|tce": [known("a Spellcaster", "spell")],
  "class:sorcerer|phb": [known("a Sorcerer", "Sorcerer spell")],
  "class:sorcerer|xphb": [both("a Sorcerer")],
  "class:warlock|phb": [known("a Warlock", "Warlock spell")],
  "class:warlock|xphb": [both("a Warlock")],
  "class:warlock|wow": [both("a Warlock")],
  "class:wizard|phb": [LONG],
  "class:wizard|xphb": WIZARD,
};

describe.skipIf(!existsSync(data))("spell payments of the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const paid = (key: string) => payments(rows.get(key)!);

  test.each(Object.entries(SLOTS))("%s also takes slots", (key, expected) => {
    expect(paid(key)).toEqual(expected);
  });

  test.each(Object.entries(NO_SLOTS))("%s takes no slot", (key, expected) => {
    expect(paid(key)).toEqual(expected);
  });

  test.each(Object.entries(FREE_CASTS))("%s gives its printed free casts", (key, expected) => {
    expect(paid(key).filter(line => !line.includes("no free use"))).toEqual(expected);
  });

  test("takes a Pact Magic slot with the use only where a record prints both", () => {
    const found = [...rows].flatMap(([key, { content: { metadata } }]) => (metadata.spellSuggestions ?? [])
      .flatMap(({ name, spellGrant }) => spellGrant?.terms?.kind === "pactSlot" ? [[key, { name, ...spellGrant }]] : []));
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(Object.entries(PACT_SLOT).map(([invocation, name]) => [`optionalFeature:${invocation}|phb`, {
      name, groupId: "spells-1", terms: { kind: "pactSlot" }, withSlot: false, daily: { uses: 1, per: "spell", recovery: "long" },
    }])));
  });

  test("imports the printed Monk level and basic Ki cost, with Wisdom and for the class that pays", () => {
    const found = new Map<string, string[]>();
    for (const [key, { content: { metadata } }] of rows) {
      for (const { name, level, spellGrant } of metadata.spellSuggestions ?? []) {
        if (spellGrant?.terms?.kind !== "resource" || spellGrant.terms.resourceKey !== "ki-points") continue;
        const { amount, resourceKey } = spellGrant.terms;
        found.set(key, [...found.get(key) ?? [], `${name}@${level ?? "_"}: ${amount} ${resourceKey}`]);
        expect(spellGrant).toMatchObject({ levelBasis: "classLevel", withSlot: false });
        expect(metadata.spellGroups).toMatchObject([{ ability: "wis" }]);
      }
    }
    expect(Object.fromEntries(found)).toEqual(KI);
    // The feature names the same spells in its text, and lists none.
    expect(rows.get("subclassFeature:shadow arts|monk|phb|shadow|phb|3|phb")!.content.metadata).not.toHaveProperty("spellSuggestions");
    // Soul Fragments stay by hand.
    expect(paid("subclass:demon hunter|demon hunter|wow|wow").filter(line => /feather fall|jump|counterspell/.test(line))).toEqual([]);
  });

  test("says how a grant's own cast differs from the spell's", () => {
    const found = Object.fromEntries([...rows].flatMap(([key, { content: { metadata } }]) => {
      const own = (metadata.spellSuggestions ?? []).filter(({ spellGrant }) => spellGrant?.castTerms);
      return own.length ? [[key, own.map(({ name, level, spellGrant }) => [`${name}@${level}`, spellGrant!.terms, spellGrant!.castTerms])]] : [];
    }));
    const channel = { kind: "resource", resourceKey: "channel-divinity", amount: 1 };
    const mind = (...spells: string[]) => spells.map(spell => [spell, channel, { takes: "action", noMaterials: true }]);
    const mantle = [["command@6", { kind: "atWill" }, { takes: "bonus action", note: expect.stringContaining("Mantle of Majesty stands") as string }]];
    expect(found).toEqual({
      "subclass:glamour|bard|phb|xge": mantle, "subclass:glamour|bard|xphb|xge": mantle, "subclass:glamour|bard|xphb|xphb": mantle,
      "subclassFeature:war god's blessing|cleric|xphb|war|xphb|6|xphb": [["shield of faith@6", channel, { brief: true }], ["spiritual weapon@6", channel, { brief: true }]],
      "subclassFeature:mind magic|cleric|xphb|knowledge|frhof|3|frhof": mind("comprehend languages@3", "detect magic@3", "detect thoughts@3", "identify@3", "mind spike@3",
        "tongues@5", "arcane eye@7", "legend lore@9", "scrying@9"),
      "optionalFeature:fiendish vigor|xphb": [["false life@undefined", { kind: "atWill" }, { highest: true }]],
      "subclassFeature:bewitching magic|warlock|xphb|archfey|xphb|14|xphb": [["misty step@14", { kind: "atWill" }, { takes: "nothing", note: expect.stringContaining("Enchantment or Illusion") as string }]],
    });
  });

  // FRHoF p. 18 asks for a Divination spell of the domain's own table.
  test("Mind Magic casts every Divination spell of the Knowledge Domain's table, from the level it is prepared", () => {
    const schools = new Map((JSON.parse(readFileSync(join(data, "spells/spells-xphb.json"), "utf8")) as { spell: { name: string; school: string }[] }).spell.map(spell => [spell.name.toLowerCase(), spell.school]));
    const spells = (key: string) => (rows.get(key)!.content.metadata.spellSuggestions ?? []).map(({ name, level }) => `${name}@${level}`);
    const domain = spells("subclass:knowledge|cleric|xphb|frhof");
    expect(domain).toHaveLength(15);
    expect(spells("subclassFeature:mind magic|cleric|xphb|knowledge|frhof|3|frhof").sort()).toEqual(domain.filter(line => schools.get(line.split("@")[0]) === "D").sort());
  });

  test("casts at will only what a record prints without a limit", () => {
    const found = [...rows].flatMap(([key, row]) => payments(row).filter(line => line.includes("atWill")).map(line => [key, line]));
    const roteCasting = found.filter(([key]) => key === "feat:boon of magic school mastery|au");
    expect(roteCasting.map(([, line]) => line)).toEqual(Array(8).fill("choice@_: atWill, slot"));
    const mastery = found.filter(([key]) => key.startsWith("classFeature:spell mastery|"));
    expect(mastery.map(([key, line]) => `${key.split("|")[2]} ${line}`).sort()).toEqual([
      "phb choice@18: atWill, no slot", "phb choice@18: atWill, no slot", "xphb choice@18: atWill, slot", "xphb choice@18: atWill, slot"]);
    expect(Object.fromEntries(found.filter(entry => !roteCasting.includes(entry) && !mastery.includes(entry))))
      .toEqual(Object.fromEntries(Object.entries(AT_WILL).map(([key, spell]) => [key, `${spell}: atWill, no slot`])));
  });

  test("reads no at will cast from a record that names an end to it", () => {
    const cast = "You can cast {@spell Mage Armor|XPHB} on yourself without expending a spell slot.";
    expect(castsAtWill([cast], "mage armor|xphb")).toBe(true);
    expect(castsAtWill([cast, "Once you do, you can't again until you finish a {@variantrule Long Rest|XPHB}."], "mage armor|xphb")).toBe(false);
  });

  // PHB p. 50: the two rituals at 3 and Commune with Nature at 10. The book names no casting ability (design D7).
  test.each(["phb", "xphb"])("lists the %s Totem Warrior's spells as rituals only", classSource => {
    const key = `subclass:totem warrior|barbarian|${classSource}|phb`;
    expect(paid(key)).toEqual(["beast sense@3: ritual, no slot", "speak with animals@3: ritual, no slot", "commune with nature@10: ritual, no slot"]);
    expect(rows.get(key)!.content.metadata.spellGroups).toEqual([{ id: "spells-1", label: "Spell package 1" }]);
  });

  // PHB pp. 118-119 and AU p. 17 write the spell in the spellbook. None of the three says it is always prepared.
  test.each([
    ["subclass:necromancer|wizard|xphb|au", "find familiar", "xphb", 3],
    ["subclassFeature:undead thralls|wizard|phb|necromancy|phb|6|phb", "animate dead", "PHB", 6],
    ["subclassFeature:shapechanger|wizard|phb|transmutation|phb|10|phb", "polymorph", "PHB", 10],
  ])("writes the spell of %s in the spellbook", (key, name, source, level) => {
    const written = rows.get(key)!.content.metadata.spellSuggestions!.filter(grant => grant.spellGrant?.book);
    expect(written).toEqual([expect.objectContaining({
      name, source, level, mode: "known", spellGrant: { groupId: "spells-1", levelBasis: "classLevel", book: true },
    })]);
  });

  // PHB p. 119: once without a slot, on itself only, back on a Short or Long Rest.
  test("gives the Shapechanger its free Polymorph", () => {
    expect(paid("subclassFeature:shapechanger|wizard|phb|transmutation|phb|10|phb")).toEqual(["polymorph@10: 1 short each, no slot"]);
  });

  test("says what every caster may change and when, and nothing on any other record", () => {
    const found = [...rows].flatMap(([key, { content: { metadata } }]) => metadata.spellChanges
      ? [[key, metadata.spellChanges.map(({ text, level }) => level ? `@${level} ${text}` : text)]] : []);
    expect(Object.fromEntries(found)).toEqual(CHANGES);
    // An owner without a line shows nothing: a new caster in the pinned data needs its text read.
    expect([...rows].filter(([, row]) => row.content.metadata.spellcasting).map(([key]) => key).sort()).toEqual(Object.keys(CHANGES).sort());
  });

  test("keeps the level a record casts a spell at", () => {
    const raised = [...rows].flatMap(([key, { content: { metadata } }]) => (metadata.spellSuggestions ?? [])
      .flatMap(({ name, spellGrant }) => spellGrant?.castLevel ? [[key, `${name} ${spellGrant.castLevel}`]] : []));
    expect(Object.fromEntries(raised)).toEqual({
      // Asmodeus repeats its species' spells, so it holds none of its own.
      "species:tiefling|phb": "hellish rebuke 2",
      "lineage:baalzebul|tiefling|phb|mtf": "ray of sickness 2",
      "lineage:fierna|tiefling|phb|mtf": "charm person 2",
      "lineage:levistus|tiefling|phb|mtf": "armor of agathys 2",
      "lineage:mephistopheles|tiefling|phb|mtf": "burning hands 2",
      "lineage:zariel|tiefling|phb|mtf": "searing smite 2",
      "lineage:variant; devil's tongue|tiefling|phb|scag": "charm person 2",
      "lineage:variant; hellfire|tiefling|phb|scag": "burning hands 2",
      "lineage:water|genasi|eepc|eepc": "create or destroy water 2",
    });
    expect(raised).toHaveLength(9);
    for (const lineage of ["asmodeus|tiefling|phb|mtf", "variant; infernal legacy|tiefling|phb|scag"]) {
      expect(rows.get(`lineage:${lineage}`)!.content.metadata).not.toHaveProperty("spellSuggestions");
    }
  });

  test("casts with the ability the record names: the feat's own increase, or another held feat's", () => {
    const linked = [...rows].flatMap(([key, { content: { metadata, choices } }]) => {
      const named = [...new Set((metadata.spellGroups ?? []).map(group => group.abilityChoiceKey))];
      const choice = choices.find(entry => entry.key === named[0]);
      const own = choice?.kind === "ability" && choice.context !== "spellcasting";
      return named.length === 1 && (own || choice?.key === "initiate-ability") ? [[key, own ? "increase" : choice!.label]] : [];
    });
    const robes = "Spellcasting ability of your Initiate of High Sorcery feat";
    expect(Object.fromEntries(linked)).toEqual({
      ...Object.fromEntries([
        "boon of misty escape|abh", "cloying mists|abh", "cold caster|frhof", "enclave magic|frhof", "fey touched|tce", "fey-touched|xphb",
        "genie magic|frhof", "inscription adept|wow", "light bringer|abh", "ritual caster|xphb", "shadow touched|tce", "shadow-touched|xphb",
        "telekinetic|tce", "telekinetic|xphb", "telepathic|tce", "telepathic|xphb", "treacherous allure|abh", "vampire touched|abh",
      ].map(name => [`feat:${name}`, "increase"])),
      ...Object.fromEntries(["black", "red", "white"].map(name => [`feat:adept of the ${name} robes|dsotdq`, robes])),
      "feat:magic connoisseur|au": "Spellcasting ability of that Magic Initiate feat",
      "feat:outlands envoy|sato": "Spellcasting ability of your Scion of the Outer Planes feat",
      "feat:warlike familiar|au": "Spellcasting ability of your Familiar Friend feat",
    });
    // No casting question is left beside the answer that decides, and each follower links the feat it follows.
    const casting = (key: string) => rows.get(key)!.content.choices.filter(choice => choice.kind === "ability" && choice.context === "spellcasting");
    const followers = linked.filter(([, label]) => label !== "increase");
    expect(linked.filter(([, label]) => label === "increase").flatMap(([key]) => casting(key))).toEqual([]);
    for (const [key, label] of followers) {
      expect(casting(key)).toHaveLength(1);
      expect(rows.get(key)!.references.map(({ target }) => target.key.toUpperCase()).join())
        .toContain(/(?:your|that) (.*) feat/.exec(label)![1].toUpperCase());
    }
    // FRHoF names no ability: the player decides.
    expect(rows.get("feat:boon of revelry|frhof")!.content.metadata.spellGroups![0]).not.toHaveProperty("abilityChoiceKey");
  });

  test("The Third Eye's See Invisibility is an option of its use, not a lasting grant", () => {
    expect(payments(rows.get("subclass:diviner|wizard|xphb|xphb")!)).toEqual([]);
    expect(rows.get("subclassFeature:the third eye|wizard|xphb|diviner|xphb|10|xphb")!.content.metadata.resources).toMatchObject([{ key: "the-third-eye" }]);
  });

  test("a Fey Wanderer's Summon Fey is the printing its class's catalog holds", () => {
    const source = (classSource: string) => rows.get(`subclass:fey wanderer|ranger|${classSource}|tce`)!.content.metadata.spellSuggestions
      ?.find(spell => spell.name === "summon fey")?.source;
    expect([source("phb"), source("xphb")]).toEqual(["tce", "xphb"]);
  });

  test("the Spirits Bard knows Guidance", () => {
    const { metadata } = rows.get("subclassFeature:channeler|bard|xphb|spirits|rhw|3|rhw")!.content;
    expect(metadata.spellSuggestions).toMatchObject([{ name: "guidance", source: "xphb", mode: "known", spellGrant: { levelBasis: "classLevel" } }]);
    expect(metadata.spellSuggestions![0].spellGrant).not.toHaveProperty("terms");
  });

  test("a free cast of a changing list is the feature's own counter", () => {
    const counters = (key: string) => rows.get(key)!.content.metadata.resources?.map(({ key: id, capacity }) => [id, capacity]);
    expect(counters("subclassFeature:natural recovery|druid|xphb|land|xphb|6|xphb")).toEqual([
      ["natural-recovery", { kind: "fixed", amount: 1 }], ["natural-recovery-free-cast", { kind: "fixed", amount: 1 }],
    ]);
    // One of the current phase; from 6 Waxing and Waning's casts replace it.
    expect(counters("subclassFeature:lunar embodiment|sorcerer|phb|lunar|dsotdq|1|dsotdq"))
      .toEqual([["lunar-embodiment", { kind: "table", by: "classLevel", table: [1, 1, 1, 1, 1, 0] }]]);
  });

  test("Spell Mastery and Signature Spells ask for spells of the Wizard's own book, paid as each edition prints", () => {
    const asked = (key: string) => rows.get(key)!.content.choices.flatMap(choice => choice.kind === "spell"
      ? [{ filter: choice.filter, count: choice.count, mode: choice.mode, terms: choice.spellGrant?.terms, withSlot: choice.spellGrant?.withSlot }] : []);
    // XPHB p. 167: a casting time of an action, always prepared, and a slot for a higher level.
    expect(asked("classFeature:spell mastery|wizard|xphb|18|xphb")).toEqual([1, 2].map(level => (
      { filter: { levels: [level], inSpellbook: true, castingUnit: "action" }, count: 1, mode: "prepared", terms: { kind: "atWill" }, withSlot: true })));
    // PHB p. 112: any casting time, "when you have them prepared".
    expect(asked("classFeature:spell mastery|wizard|phb|18|phb")).toEqual([1, 2].map(level => (
      { filter: { levels: [level], inSpellbook: true }, count: 1, mode: "innate", terms: { kind: "atWill", whilePrepared: true }, withSlot: false })));
    for (const book of ["xphb", "phb"]) {
      expect(asked(`classFeature:signature spells|wizard|${book}|20|${book}`)).toEqual([{ filter: { levels: [3], inSpellbook: true }, count: 2, mode: "prepared",
        terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" }, withSlot: true }]);
    }
  });

  test("Book of Ancient Secrets asks for two level 1 rituals of any class, cast as rituals only", () => {
    const pick = rows.get("optionalFeature:book of ancient secrets|phb")!.content.choices.find(choice => choice.kind === "spell");
    expect(pick).toMatchObject({ count: 2, filter: { levels: [1], ritual: true }, spellGrant: { terms: { kind: "ritual" }, withSlot: false } });
    expect(pick).not.toHaveProperty("filter.classes");
  });

  test("every reviewed spellbook pick is a choice the catalog accepts", () => {
    for (const key of ["spell mastery|wizard|xphb|18|xphb", "spell mastery|wizard|phb|18|phb", "signature spells|wizard|xphb|20|xphb"]) {
      const { metadata, choices } = rows.get(`classFeature:${key}`)!.content;
      expect(validatePcCatalogOption({ kind: "classFeature", name: "Mastery", description: "Rules.", metadata, choices })).toMatchObject({ ok: true });
    }
  });

  test("leaves no cast where the record prints none", () => {
    // Blessing of Moonlight keeps its own counter and Tranquility is an effect.
    expect(paid("subclass:moon|bard|xphb|frhof").filter(line => line.startsWith("moonbeam"))).toEqual(["moonbeam@6: no free use, slot unset"]);
    for (const key of ["subclass:open hand|monk|phb|phb", "subclass:open hand|monk|xphb|phb"]) {
      expect(paid(key)).toEqual(["sanctuary@11: no free use, slot unset"]);
    }
    expect(rows.get("subclassFeature:blessing of moonlight|bard|xphb|moon|frhof|6|frhof")!.content.metadata.resources)
      .toMatchObject([{ key: "blessing-of-moonlight" }]);
  });
});
