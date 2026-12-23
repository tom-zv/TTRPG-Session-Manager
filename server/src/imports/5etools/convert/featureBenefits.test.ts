import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { pcUnarmedAttacks, type PcUnarmedRule } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import { isFirearm } from "shared/domain/encounters/dnd5e/pcWeaponRules.js";
import { FEATURE_BENEFITS } from "./featureBenefits.js";
import { FIELD_CORRECTIONS } from "./fieldCorrections.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { buildItemImportPlan } from "./item-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The reviewed entries of featureBenefits.ts against the pinned 5etools records themselves, so a key that matches no
// record, or a grant that is not the printed one, fails. It needs the importer's cache (CATALOG_CACHE, or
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

/** A converted row's training, picks, defenses and senses in one line each, long pools as `*`. */
function granted(row: PcCatalogImportRow): string[] {
  const { metadata, choices } = row.content;
  const picks = choices.flatMap(choice => {
    if (choice.kind === "spell") return [`${choice.count} spell level ${choice.filter.levels?.join()} ${choice.filter.classes?.join()}`];
    if (choice.kind !== "proficiency" && choice.kind !== "skill") return [];
    const groups = new Map<string, string[]>();
    for (const value of choice.values) {
      const kind = choice.kind === "skill" ? "skill" : value.category ?? "";
      const name = choice.kind === "skill" ? value.value : value.value.slice(kind.length + 1);
      groups.set(kind, [...groups.get(kind) ?? [], name + (value.rank ? "!" : "")]);
    }
    const from = [...groups].map(([kind, names]) => `${kind} ${kind === "language" || kind === "tool" || names.length > 9
      ? `*${names.some(name => name.endsWith("!")) ? "!" : ""}` : names.join("/")}`).join(" or ");
    const instead = choice.kind === "proficiency" && choice.substituteFor ? ` instead of ${choice.substituteFor}` : "";
    return [`${choice.count} ${from}${instead}`];
  });
  return [
    ...(metadata.groups ?? []).map(group => `one of ${group.alternatives.map(entry => entry.label).join(", ")}`),
    ...(metadata.proficiencies ?? []).filter(entry => !entry.branch).map(entry => `${entry.kind}:${entry.value}${entry.rank ? "!" : ""}`),
    ...picks,
    ...(metadata.defenses ?? []).map(entry => `${entry.category}:${entry.value}${entry.conditionNote ? ` (${entry.conditionNote})` : ""}`),
    ...Object.entries(metadata.speeds ?? {}).filter(([mode]) => mode !== "walk").map(([mode, distance]) => `${mode} ${distance} ft.`),
    ...(metadata.walkingSpeeds ?? []).map(({ mode, restriction }) => `${mode} as walking${restriction ? ` (${restriction})` : ""}`),
    ...(metadata.speedBonus ? [`+${metadata.speedBonus.amount} ft. ${metadata.speedBonus.modes.join("/")}${metadata.speedBonus.when ? ` (${metadata.speedBonus.when})` : ""}`] : []),
    ...Object.entries(metadata.senses ?? {}).map(([sense, distance]) => `${sense} ${distance}`),
    ...(metadata.senseEffects ?? []).map(entry => `${entry.sense} ${entry.mode === "add" ? "+" : ""}${entry.distance}`),
  ];
}

const HEAVY = "armor:heavy", MEDIUM = "armor:medium", LIGHT = "armor:light", SHIELD = "armor:shield";
const SIMPLE = "weapon:simple", MARTIAL = "weapon:martial";
const LANGUAGE = "1 language *";
const AURA = "In your Aura of Protection, inactive while Incapacitated";
const CHEMIST = ["resistances:acid", "resistances:poison", "conditionImmunities:poisoned"];
const POISON_AND_DISEASE = ["immunities:poison", "conditionImmunities:poisoned", "conditionImmunities:disease"];
const physical = (note?: string) => ["bludgeoning", "piercing", "slashing"].map(type => `resistances:${type}${note ? ` (${note})` : ""}`);

/** Record → what it prints. A pick the record's own text or fields already asked is listed with the reviewed ones. */
const PRINTED: Readonly<Record<string, string[]>> = {
  "subclassFeature:bonus proficiency|cleric|phb|death|dmg|1|dmg": [MARTIAL],
  "subclassFeature:bonus proficiency|cleric|phb|life|phb|1|phb": [HEAVY],
  "subclassFeature:bonus proficiency|cleric|phb|nature|phb|1|phb": [HEAVY],
  "subclassFeature:bonus proficiencies|cleric|phb|tempest|phb|1|phb": [MARTIAL, HEAVY],
  "subclassFeature:bonus proficiencies|cleric|phb|war|phb|1|phb": [MARTIAL, HEAVY],
  "subclassFeature:bonus proficiency|cleric|phb|solidarity (psa)|psa|1|psa": [HEAVY],
  "subclassFeature:bonus proficiency|cleric|phb|strength (psa)|psa|1|psa": [HEAVY],
  "subclassFeature:bonus proficiencies|cleric|phb|zeal (psa)|psa|1|psa": [MARTIAL, HEAVY],
  "subclassFeature:arcane initiate|cleric|phb|arcana|scag|1|scag": ["skill:arcana"],
  "subclassFeature:bonus proficiencies|cleric|phb|order|tce|1|tce": [HEAVY, "1 skill intimidation/persuasion"],
  "subclassFeature:implement of peace|cleric|phb|peace|tce|1|tce": ["1 skill insight/performance/persuasion"],
  "subclassFeature:bonus proficiencies|cleric|phb|twilight|tce|1|tce": [MARTIAL, HEAVY],
  "subclassFeature:bonus proficiency|cleric|phb|forge|xge|1|xge": [HEAVY, "tool:smith's tools"],
  "subclassFeature:student of arcana|cleric|xphb|arcana|au|3|au": ["1 skill arcana/history/insight/medicine/persuasion/religion"],
  "subclassFeature:giant power|barbarian|phb|giant|bgg|3|bgg": ["language:giant", "1 language * instead of language-giant"],
  "subclassFeature:primal lore|bard|xphb|moon|frhof|3|frhof": ["language:druidic", "1 skill animal handling/insight/medicine/nature/perception/survival"],
  "subclassFeature:channeler|bard|xphb|spirits|rhw|3|rhw": ["tool:playing cards"],
  "subclassFeature:bonus proficiencies|bard|phb|swords|xge|3|xge": [MEDIUM, "weapon:scimitar"],
  "subclassFeature:bonus proficiencies|bard|phb|valor|phb|3|phb": [MEDIUM, SHIELD, MARTIAL],
  "classFeature:druidic|druid|xphb|1|xphb": ["language:druidic"],
  "classFeature:druidic|druid|phb|1|phb": ["language:druidic"],
  "subclassFeature:speech of the woods|druid|phb|shepherd|xge|2|xge": ["language:sylvan"],
  "subclassFeature:bonus proficiencies|fighter|phb|rune knight|tce|3|tce": ["tool:smith's tools", "language:giant"],
  "subclassFeature:bonus proficiency|fighter|phb|cavalier|xge|3|xge": ["1 skill animal handling/history/insight/performance/persuasion or language *"],
  "subclassFeature:bonus proficiency|fighter|phb|samurai|xge|3|xge": ["1 skill history/insight/performance/persuasion or language *"],
  "subclassFeature:arcane archer lore|fighter|xphb|arcane archer|au|3|au": [
    "skill:arcana", "skill:nature",
    "1 skill acrobatics/animal handling/athletics/history/insight/intimidation/persuasion/perception/survival instead of skill-arcana",
    "1 skill acrobatics/animal handling/athletics/history/insight/intimidation/persuasion/perception/survival instead of skill-nature",
  ],
  "subclassFeature:arcane archer lore|fighter|phb|arcane archer|xge|3|xge": ["1 skill arcana/nature"],
  "subclassFeature:knightly envoy|fighter|xphb|banneret|frhof|3|frhof": ["1 skill insight/intimidation/persuasion/performance", LANGUAGE],
  "subclassFeature:draconic disciple|monk|phb|ascendant dragon|ftd|3|ftd": [LANGUAGE],
  "subclassFeature:bonus proficiencies|monk|phb|drunken master|xge|3|xge": ["skill:performance", "tool:brewer's supplies"],
  "subclassFeature:bonus proficiencies|monk|xphb|mystic brews|wow|3|wow": [
    "skill:performance", "tool:brewer's supplies", "1 skill acrobatics/athletics/history/insight/religion/stealth instead of skill-performance",
  ],
  "subclassFeature:armor training|mystic|uathemysticclass|avatar|uathemysticclass|1|uathemysticclass": [MEDIUM, SHIELD],
  "subclassFeature:martial training|mystic|uathemysticclass|soul knife|uathemysticclass|1|uathemysticclass": [MEDIUM, MARTIAL],
  "classFeature:deft explorer|ranger|xphb|2|xphb": ["2 language *"],
  "classFeature:deft explorer|ranger|phb|1|tce": ["2 language *"],
  "classFeature:deft explorer|demon hunter|wow|2|wow": ["2 language *"],
  "subclassFeature:draconic gift|ranger|phb|drakewarden|ftd|3|ftd": [LANGUAGE],
  "subclassFeature:otherworldly glamour|ranger|xphb|fey wanderer|xphb|3|xphb": ["1 skill deception/performance/persuasion"],
  "classFeature:thieves' cant|rogue|xphb|1|xphb": ["language:thieves-cant", LANGUAGE],
  "classFeature:thieves' cant|rogue|phb|1|phb": ["language:thieves-cant"],
  "subclassFeature:master of intrigue|rogue|phb|mastermind|xge|3|xge": ["tool:disguise kit", "tool:forgery kit", "1 tool *", "2 language *"],
  "subclassFeature:assassin's tools|rogue|xphb|assassin|xphb|3|xphb": ["tool:disguise kit", "tool:poisoner's kit"],
  "subclassFeature:bonus proficiencies|rogue|phb|assassin|phb|3|phb": ["tool:disguise kit", "tool:poisoner's kit"],
  "classFeature:bonus proficiencies|expert sidekick|tce|1|tce": [LIGHT, SIMPLE, "1 save dex/int/cha", "5 skill *", "2 tool *"],
  "classFeature:bonus proficiencies|spellcaster sidekick|tce|1|tce": [
    LIGHT, SIMPLE, "1 save wis/int/cha", "2 skill arcana/history/insight/investigation/medicine/performance/persuasion/religion",
  ],
  "classFeature:bonus proficiencies|warrior sidekick|tce|1|tce": [
    LIGHT, MEDIUM, HEAVY, SHIELD, SIMPLE, MARTIAL, "1 save str/dex/con",
    "2 skill acrobatics/animal handling/athletics/intimidation/nature/perception/survival",
  ],
  "classFeature:sharp mind|expert sidekick|tce|18|tce": ["1 save int/wis/cha"],
  "subclassFeature:dragon ancestor|sorcerer|phb|draconic|phb|1|phb": [
    "one of Black (acid), Blue (lightning), Brass (fire), Bronze (lightning), Copper (acid), Gold (fire), Green (poison), Red (fire), Silver (cold), White (cold)", "language:draconic",
  ],
  "subclassFeature:elemental affinity|sorcerer|xphb|draconic|xphb|6|xphb": ["1 resistances acid/cold/fire/lightning/poison"],
  "subclassFeature:wind speaker|sorcerer|phb|storm|xge|1|xge": ["language:primordial"],
  "subclassFeature:hex warrior|warlock|phb|hexblade|xge|1|xge": [MEDIUM, SHIELD, MARTIAL],
  "subclassFeature:training in war and song (bladesinging)|wizard|phb|bladesinging|tce|2|tce": [LIGHT, "skill:performance"],
  "subclassFeature:training in war and song|wizard|xphb|bladesinger|frhof|3|frhof": [
    ..."battleaxe,flail,longsword,morningstar,rapier,scimitar,shortsword,trident,war pick,warhammer,whip".split(",").map(name => `weapon:${name}`),
    "1 skill acrobatics/athletics/performance/persuasion",
  ],
  "species:dwarf (kaladesh)|psk": ["language:common", "language:dwarvish", "2 tool *!", "resistances:poison", "darkvision 60"],
  "lineage:keldon|human|phb|psd": ["skill:athletics", "language:keldon", "save:str"],

  "subclassFeature:chemical mastery|artificer|efa|alchemist|efa|15|efa": CHEMIST,
  "subclassFeature:chemical mastery|artificer|tce|alchemist|tce|15|tce": CHEMIST,
  "subclassFeature:avatar of battle|cleric|phb|war|phb|17|phb": physical("From nonmagical attacks"),
  "subclassFeature:avatar of battle|cleric|phb|strength (psa)|psa|17|psa": physical("From nonmagical attacks"),
  "subclassFeature:avatar of battle|cleric|xphb|war|xphb|17|xphb": physical(),
  "subclassFeature:eyes of night|cleric|phb|twilight|tce|1|tce": ["darkvision 300"],
  "subclassFeature:soul of the forge|cleric|phb|forge|xge|6|xge": ["resistances:fire"],
  "subclassFeature:saint of forge and fire|cleric|phb|forge|xge|17|xge": ["immunities:fire", ...physical("From nonmagical attacks, while wearing heavy armor")],
  "subclassFeature:aura of deathly endurance|death knight|wow|ebon blade|wow|7|wow": ["cold", "necrotic", "psychic"].map(type => `resistances:${type} (${AURA})`),
  "classFeature:improved spectral sight|demon hunter|wow|18|wow": ["truesight 30"],
  "subclassFeature:spectral sight|demon hunter|wow|demon hunter|wow|3|wow": ["blindsight 10"],
  "subclassFeature:nature's ward|druid|xphb|land|xphb|10|xphb": ["conditionImmunities:poisoned"],
  "subclassFeature:fungal body|druid|phb|spores|tce|14|tce": ["blinded", "deafened", "frightened", "poisoned"].map(name => `conditionImmunities:${name}`),
  "subclassFeature:nature's ward|druid|phb|land|phb|10|phb": POISON_AND_DISEASE,
  "subclassFeature:inspiring commander|fighter|xphb|banneret|frhof|18|frhof": ["conditionImmunities:charmed", "conditionImmunities:frightened"],
  "subclassFeature:ascendant aspect|monk|phb|ascendant dragon|ftd|17|ftd": ["blindsight 10"],
  "subclassFeature:darkvision|monk|xphb|shadow|xphb|3|xphb": ["darkvision +60"],
  "classFeature:purity of body|monk|phb|10|phb": POISON_AND_DISEASE,
  "classFeature:psionic body|mystic|uathemysticclass|20|uathemysticclass": [...physical(), ...POISON_AND_DISEASE],
  "classFeature:aura of courage|paladin|xphb|10|xphb": [`conditionImmunities:frightened (${AURA})`],
  "classFeature:aura of courage|paladin|phb|10|phb": ["conditionImmunities:frightened (While conscious)"],
  "subclassFeature:supernatural resistance|paladin|phb|oathbreaker|dmg|15|dmg": physical("From nonmagical weapons"),
  "subclassFeature:aura of devotion|paladin|phb|devotion|phb|7|phb": ["conditionImmunities:charmed (While conscious)"],
  "subclassFeature:aura of devotion|paladin|xphb|devotion|xphb|7|xphb": [`conditionImmunities:charmed (${AURA})`],
  "subclassFeature:aura of warding|paladin|xphb|ancients|xphb|7|xphb": ["necrotic", "psychic", "radiant"].map(type => `resistances:${type} (${AURA})`),
  "classFeature:feral senses|ranger|xphb|18|xphb": ["blindsight 30"],
  "subclassFeature:umbral sight|ranger|xphb|gloom stalker|xphb|3|xphb": ["darkvision +60"],
  "subclassFeature:frigid explorer|ranger|xphb|winter walker|frhof|3|frhof": ["resistances:cold"],
  "subclassFeature:ancient might|ranger|xphb|hollow warden|rhw|15|rhw": ["conditionImmunities:exhaustion"],
  "subclassFeature:power of shadow|sorcerer|xphb|shadow|rhw|3|rhw": ["darkvision 120", "blindsight 10"],
  "subclassFeature:eyes of the dark|sorcerer|phb|shadow|xge|1|xge": ["darkvision 120"],
  "subclassFeature:heart of the storm|sorcerer|phb|storm|xge|6|xge": ["resistances:lightning", "resistances:thunder"],
  "subclassFeature:wind soul|sorcerer|phb|storm|xge|18|xge": ["immunities:lightning", "immunities:thunder", "fly 60 ft."],
  "subclassFeature:fire in the veins|sorcerer|phb|pyromancer (psk)|psk|6|psk": ["resistances:fire"],
  "subclassFeature:fiery soul|sorcerer|phb|pyromancer (psk)|psk|18|psk": ["immunities:fire"],
  "subclassFeature:oceanic soul|warlock|phb|fathomless|tce|6|tce": ["resistances:cold"],
  "subclassFeature:radiant soul|warlock|phb|celestial|xge|6|xge": ["resistances:radiant"],
  "subclassFeature:radiant soul|warlock|xphb|celestial|xphb|6|xphb": ["resistances:radiant"],
  "subclassFeature:beguiling defenses|warlock|xphb|archfey|xphb|10|xphb": ["conditionImmunities:charmed"],
  "subclassFeature:beguiling defenses|warlock|phb|archfey|phb|10|phb": ["conditionImmunities:charmed"],
  "subclassFeature:necrotic husk|warlock|xphb|undead|rhw|10|rhw": ["resistances:necrotic"],
  "subclassFeature:necrotic husk|warlock|phb|undead|vrgr|10|vrgr": ["resistances:necrotic"],
  "subclassFeature:necromancy spellbook|wizard|xphb|necromancer|au|3|au": ["resistances:necrotic"],
  "subclassFeature:inured to undeath|wizard|phb|necromancy|phb|10|phb": ["resistances:necrotic"],
  "species:grimlock|dmg": ["language:undercommon", "conditionImmunities:blinded", "blindsight 30"],

  "classFeature:thaumaturge|cleric|xphb|1|xphb": ["1 spell level 0 Cleric"],
  "classFeature:magician|druid|xphb|1|xphb": ["1 spell level 0 Druid"],
  "classFeature:warden|druid|xphb|1|xphb": [MARTIAL, MEDIUM],
  "subclassFeature:desert|barbarian|phb|storm herald|xge|6|xge": ["resistances:fire"],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|6|xge": ["resistances:lightning", "swim 30 ft."],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|6|xge": ["resistances:cold"],

  "classFeature:fast movement|barbarian|xphb|5|xphb": ["+10 ft. walk (noHeavyArmor)"],
  "classFeature:fast movement|barbarian|phb|5|phb": ["+10 ft. walk (noHeavyArmor)"],
  "classFeature:roving|ranger|xphb|6|xphb": ["climb as walking", "swim as walking", "+10 ft. walk (noHeavyArmor)"],
  "classFeature:deft explorer improvement|ranger|phb|6|tce": ["climb as walking", "swim as walking", "+5 ft. walk"],
  "subclassFeature:aura of alacrity|paladin|phb|glory|tce|7|tce": ["+10 ft. walk"],
  "subclassFeature:aura of alacrity|paladin|xphb|glory|xphb|7|xphb": ["+10 ft. walk"],
  "subclassFeature:superior mobility|rogue|phb|scout|xge|9|xge": ["+10 ft. walk/climb/swim"],
  "subclassFeature:aquatic affinity|druid|xphb|sea|xphb|6|xphb": ["swim as walking"],
  "subclassFeature:second-story work|rogue|xphb|thief|xphb|3|xphb": ["climb as walking"],
  "subclassFeature:gift of the sea|warlock|phb|fathomless|tce|1|tce": ["swim 40 ft."],
  "optionalFeature:gift of the depths|xphb": ["swim as walking"],
  "optionalFeature:gift of the depths|xge": ["swim as walking"],
  "lineage:ixalan|goblin|psz|psx": ["climb 25 ft."],
  "feat:athlete|xphb": ["climb as walking"],
  "feat:child of the sea|wow": ["swim as walking"],
  "feat:boon of speed|xphb": ["+30 ft. walk"],
  "feat:mark of passage|efa": ["+5 ft. walk"],
  "feat:mobile|phb": ["+10 ft. walk"],
  "feat:speedy|xphb": ["+10 ft. walk"],
  "feat:squat nimbleness|xge": ["1 skill acrobatics/athletics", "+5 ft. walk"],
  "feat:transmuted anatomy|au": ["+5 ft. walk"],
};

/** Each pick as `key: values`. */
const picksOf = (row: PcCatalogImportRow) => Object.fromEntries(row.content.choices.flatMap(choice =>
  choice.kind === "proficiency" ? [[choice.key, `${choice.count} of ${choice.values.map(value => value.value).join(",")}`]] : []));
const FEY_LANGUAGES = "language:elvish,language:gnomish,language:goblin,language:sylvan";

describe.skipIf(!existsSync(data))("reviewed feature entries against the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);

  test("every entry's key is a pinned record", () => {
    expect(Object.keys(FEATURE_BENEFITS).filter(key => !rows.has(key))).toEqual([]);
  });

  test.each(Object.entries(PRINTED))("%s grants what it prints", (key, printed) => {
    const row = rows.get(key);
    if (!row) throw new Error(`Missing ${key}`);
    expect(Object.hasOwn(FEATURE_BENEFITS, key)).toBe(true);
    expect(granted(row)).toEqual(printed);
    expect(validatePcCatalogOption({
      kind: row.kind, name: row.name, description: "Rules.", level: row.level, metadata: row.content.metadata, choices: row.content.choices,
    } as never)).toMatchObject({ ok: true });
  });

  test("the Armor Class rules of features, feats and the Taunka", () => {
    const vitals = (key: string) => {
      const { armorBonus, armorFormulas, mediumArmorDexterity } = rows.get(key)!.content.metadata;
      return { ...(armorBonus ? { armorBonus } : {}), ...(armorFormulas ? { formula: armorFormulas.map(({ base, abilities, armor, shield }) => [base, ...abilities, armor, shield].join(" ")) } : {}),
        ...(mediumArmorDexterity ? { mediumArmorDexterity } : {}) };
    };
    const always = { armorBonus: { when: "always", amount: 1 } };
    expect(Object.fromEntries([
      "species:tortle|mpmm", "feat:dragon hide|xge", "feat:medium armor master|xphb", "feat:medium armor master|phb",
      "classFeature:improved defense|warrior sidekick|tce|10|tce", "species:tauren|wow", ...[...rows.keys()].filter(key => key.startsWith("lineage:tauren;")),
      "feat:dual wielder|phb", "feat:revenant blade|erlw",
    ].map(key => [key, vitals(key)]))).toEqual({
      "species:tortle|mpmm": { formula: ["17 any allowed"] }, "feat:dragon hide|xge": { formula: ["13 dex none allowed"] },
      "feat:medium armor master|xphb": { mediumArmorDexterity: 3 }, "feat:medium armor master|phb": { mediumArmorDexterity: 3 },
      "classFeature:improved defense|warrior sidekick|tce|10|tce": always,
      "species:tauren|wow": {}, "lineage:tauren; taunka lineage|tauren|wow|wow": always,
      "lineage:tauren; highmountain lineage|tauren|wow|wow": {}, "lineage:tauren; mulgore lineage|tauren|wow|wow": {},
      // What the hands hold stays text.
      "feat:dual wielder|phb": {}, "feat:revenant blade|erlw": {},
    });
  });

  test("the rules for the attacks of equipped weapons, and no other record", () => {
    const ruled = [...rows].flatMap(([key, { content: { metadata } }]) => metadata.weaponRules ? [[key, metadata.weaponRules.join()]] : []);
    expect(Object.fromEntries(ruled)).toEqual({
      "classFeature:martial arts|monk|xphb|1|xphb": "monk2024", "classFeature:dexterous attacks|monk|xphb|1|xphb": "monk2024",
      "classFeature:martial arts|monk|phb|1|phb": "monk2014",
      "subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa": "magicIntelligence",
      "subclassFeature:battle ready|artificer|tce|battle smith|tce|3|tce": "magicIntelligence",
      "feat:revenant blade|erlw": "revenantBlade",
      "feat:archery|xphb": "archery", "optionalFeature:archery|phb": "archery",
      "feat:dueling|xphb": "dueling", "optionalFeature:dueling|phb": "dueling",
      "feat:thrown weapon fighting|xphb": "thrownWeapon", "optionalFeature:thrown weapon fighting|tce": "thrownWeapon",
      "subclassFeature:aura of hate|paladin|phb|oathbreaker|dmg|7|dmg": "auraOfHate",
    });
  });

  test("the unarmed strikes and natural attacks, and no other record", () => {
    const ruled = [...rows].flatMap(([key, { content: { metadata } }]) => metadata.unarmedRules ? [[key, metadata.unarmedRules.join()]] : []);
    expect(Object.fromEntries(ruled)).toEqual({
      "classFeature:martial arts|monk|xphb|1|xphb": "monk2024", "classFeature:martial arts die|monk|xphb|1|xphb": "monk2024",
      "classFeature:martial arts|monk|phb|1|phb": "monk2014",
      "subclassFeature:bardic damage|bard|xphb|dance|xphb|3|xphb": "bardicDamage",
      "subclassFeature:soul knife|mystic|uathemysticclass|soul knife|uathemysticclass|1|uathemysticclass": "psychicKnives",
      "feat:unarmed fighting|xphb": "unarmedFighting", "optionalFeature:unarmed fighting|tce": "unarmedFighting",
      "feat:tavern brawler|xphb": "tavernBrawler", "feat:tavern brawler|phb": "tavernBrawler", "feat:dragon hide|xge": "claws4",
      "species:aarakocra|mpmm": "talons6", "species:aarakocra|eepc": "talons4", "species:aarakocra|dmg": "talons4",
      "species:centaur|mpmm": "hooves6", "species:centaur|ggr": "hooves4", "species:centaur|mot": "hooves4",
      "species:dhampir|rhw": "vampiricBiteDamage", "species:dhampir|vrgr": "vampiricBite", "species:gnoll|dmg": "bite4", "species:leonin|mot": "claws4",
      "species:lizardfolk|mpmm": "bite6Slashing", "species:lizardfolk|vgm": "bite6", "species:lupin|rhw": "slashing",
      "species:minotaur|mpmm": "horns6", "species:minotaur|ggr": "horns6", "species:minotaur|mot": "horns6", "species:minotaur (amonkhet)|psa": "horns6Bludgeoning",
      "species:naga|psa": "bite4,constrict6", "species:satyr|mpmm": "ram6", "species:satyr|mot": "ram4",
      "species:tabaxi|mpmm": "claws6", "species:tabaxi|vgm": "claws4", "species:tortle|mpmm": "claws6", "species:tortle|ttp": "claws4",
      "species:tauren|wow": "horns6", "lineage:tauren; highmountain lineage|tauren|wow|wow": "horns6",
      "lineage:tauren; mulgore lineage|tauren|wow|wow": "horns6", "lineage:tauren; taunka lineage|tauren|wow|wow": "horns6",
    });
  });

  test("each natural attack's die and damage type are the ones its record prints", () => {
    const lineOf = (rule: PcUnarmedRule) => pcUnarmedAttacks(new Map([[rule, 0]]), {
      rows: [], weaponRules: new Set(), abilities: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 }, armor: false, shield: false })[0];
    const natural = [...rows].filter(([key, row]) => /^(?:species|lineage):|dragon hide|soul knife/.test(key) && row.content.metadata.unarmedRules);
    expect(natural).toHaveLength(30);
    for (const [key, { content }] of natural) {
      const text = JSON.stringify(content).toLowerCase();
      for (const rule of content.metadata.unarmedRules!) {
        const { dice, type } = lineOf(rule).damage[0];
        expect([key, text.includes(type), !dice || text.includes(`1d${dice.sides}`)]).toEqual([key, true, true]);
      }
    }
  });

  // PHB p47, XPHB p51: +2 at levels 1 to 8, +3 at 9 to 15, +4 from 16. The WoW Shaman refers to the XPHB record.
  test("Rage says its damage bonus by level, and nothing on the sheet's attacks", () => {
    for (const book of ["phb", "xphb"]) {
      const { sections, metadata } = rows.get(`classFeature:rage|barbarian|${book}|1|${book}`)!.content;
      expect(sections.at(-1)).toEqual({ title: "Rage Damage by level", text: "+2 from level 1, +3 from level 9 and +4 from level 16 of this class." });
      expect(metadata.weaponRules).toBeUndefined();
    }
    expect(rows.get("class:shaman|wow")!.references.some(({ target }) => target.key === "classFeature:rage|barbarian|xphb|1|xphb")).toBe(true);
    expect([...rows.values()].filter(row => row.content.sections.some(section => section.title === "Rage Damage by level"))).toHaveLength(2);
  });

  test("a base weapon is a firearm for the sheet exactly where its record says so", () => {
    const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
    const { records } = buildItemImportPlan({ items: read("items.json"), base: read("items-base.json"), variants: read("magicvariants.json") });
    const weapons = records.filter(({ upstreamKind, details }) => upstreamKind === "base" && details.damage);
    const flagged = weapons.filter(({ details }) => (details.upstream as { record: { firearm?: boolean } }).record.firearm).map(item => `${item.name}|${item.source}`);
    const seen = weapons.filter(({ name, category, details: { damage, properties } }) =>
      isFirearm({ rowId: name, name, quantity: 1, rules: { category, weapon: { damage: damage!, properties } } })).map(item => `${item.name}|${item.source}`);
    expect(flagged).toEqual(expect.arrayContaining(["Pistol|XPHB", "Musket|XPHB", "Laser Rifle|XDMG"]));
    expect(seen).toEqual(flagged);
  });

  test("a fixed speed its text bars in armor, and no other", () => {
    const barred = [...rows].flatMap(([key, { content: { metadata } }]) => (metadata.speedRestrictions ?? [])
      .map(({ mode, restriction }) => [key, `${mode} ${metadata.speeds?.[mode]} ${restriction}`]));
    expect(Object.fromEntries(barred)).toEqual({
      "species:aarakocra|eepc": "fly 50 noMediumOrHeavyArmor",
      "species:aven|psa": "fly 30 noMediumOrHeavyArmor",
      "species:aven|psd": "fly 30 noMediumOrHeavyArmor",
      "species:siren|psx": "fly 30 noMediumOrHeavyArmor",
      "species:kor|psz": "climb 30 noHeavyArmor",
      "lineage:variant; winged|tiefling|phb|scag": "fly 30 noHeavyArmor",
      "lineage:ixalan|goblin|psz|psx": "climb 25 noMediumOrHeavyArmor",
    });
  });

  test("a pick offers its own edition's languages", () => {
    const offered = (key: string) => Object.values(picksOf(rows.get(key)!)).join();
    // 2014 lists Draconic as exotic and has no Common Sign Language; 2024 is the reverse on both counts.
    for (const key of ["subclassFeature:draconic disciple|monk|phb|ascendant dragon|ftd|3|ftd", "subclassFeature:draconic gift|ranger|phb|drakewarden|ftd|3|ftd"]) {
      expect(offered(key)).toContain("language:draconic");
      expect(offered(key)).not.toContain("language:common-sign-language");
    }
    expect(offered("classFeature:deft explorer|demon hunter|wow|2|wow")).toContain("language:common-sign-language");
  });

  test("the WoW and MTF picks offer their own books' languages", () => {
    const languages = (key: string) => rows.get(key)!.content.choices.flatMap(choice => choice.kind === "proficiency"
      ? choice.values.filter(value => value.category === "language").map(value => value.value.slice("language:".length)) : []);
    const modern = ("common,common-sign-language,draconic,dwarvish,elvish,giant,gnomish,goblin,halfling,orc,"
      + "abyssal,celestial,deep-speech,druidic,infernal,primordial,sylvan,thieves-cant,undercommon").split(",");
    expect(languages("classFeature:deft explorer|ranger|xphb|2|xphb")).toEqual(modern);
    expect(languages("classFeature:deft explorer|demon hunter|wow|2|wow")).toEqual([...modern,
      ..."darnassian,eredun,forsaken,furbolg,kalimag,moonkin,nathrezim,nazja,nerglish,nerubian,ogre,quilboar,shath-yar,taur-ahe,thalassian".split(",")]);
    expect(languages("lineage:githyanki|gith|mtf|mtf")).toEqual("common,dwarvish,elvish,giant,gnomish,goblin,halfling,orc".split(","));
  });

  test("corrected records say what their text prints", () => {
    expect(Object.keys(FIELD_CORRECTIONS).filter(key => !rows.has(key))).toEqual([]);
    const metadata = (key: string) => rows.get(key)!.content.metadata;
    const picks = (key: string) => picksOf(rows.get(key)!);
    // Only Shadowmoor Kithkin has Darkvision.
    expect(metadata("species:kithkin|lfl").senses).toBeUndefined();
    expect(metadata("lineage:kithkin; lorwyn|kithkin|lfl|lfl").senses).toBeUndefined();
    expect(metadata("lineage:kithkin; shadowmoor|kithkin|lfl|lfl").senses).toEqual({ darkvision: 120 });
    // A Tiefling's Darkvision is 60 feet whatever the legacy: the Abyssal one adds none of its own.
    expect([metadata("species:tiefling|xphb").senses, metadata("lineage:tiefling; abyssal legacy|tiefling|xphb|xphb").senses])
      .toEqual([{ darkvision: 60 }, undefined]);
    // Light uses Charisma, asked of nobody.
    expect(metadata("species:aasimar|mpmm").spellGroups).toMatchObject([{ ability: "cha" }]);
    expect(rows.get("species:aasimar|mpmm")!.content.choices.map(choice => choice.key)).not.toContain("spellcasting-ability");
    // The Ixalan goblin keeps the goblin's fire and psychic resistance.
    expect(metadata("species:goblin|psz").defenses?.map(entry => entry.value)).toEqual(["fire", "psychic"]);
    expect(metadata("lineage:ixalan|goblin|psz|psx").replacesParentGrants).toBeUndefined();
    expect(picks("lineage:vahadar|elf (kaladesh)|psk|psk")["language-1-anyStandard"]).toMatch(/^1 of language:/);
    expect(Object.values(picks("lineage:githyanki|gith|mtf|mtf"))).toEqual(expect.arrayContaining([expect.stringMatching(/^1 of skill:.*tool:/), expect.stringMatching(/^1 of language:/)]));
    // Common and Goblin: the half-orc's Orc goes.
    expect(metadata("lineage:variant; mark of finding|half-orc|phb|erlw")).toMatchObject({
      proficiencies: [{ value: "goblin" }], replacesParentGrants: ["language-orc"],
    });
    expect(metadata("lineage:variant; mark of detection|half-elf|phb|erlw").spellGroups).toMatchObject([{ ability: "wis" }]);
    expect(metadata("lineage:ixalan; blue|merfolk|psz|psx").spellGroups).toMatchObject([{ ability: "int" }]);
    for (const key of Object.keys(FIELD_CORRECTIONS).filter(key => key.startsWith("subclass:psi warrior"))) {
      expect([key, metadata(key).spellGroups?.map(group => group.ability)]).toEqual([key, ["int"]]);
    }
    expect(picks("background:feylost|wbtw")).toMatchObject({ "language-1": `1 of ${FEY_LANGUAGES}` });
    expect(picks("background:feylost|wbtw")["language-1-anyStandard"]).toBeUndefined();
  });

  // AU p. 31: "the same list you selected for the Magic Initiate feat's cantrips" and that feat's ability.
  test("Magic Connoisseur asks one ability for whichever list, and links every Magic Initiate it can follow", () => {
    const { content, references } = rows.get("feat:magic connoisseur|au")!;
    expect(content.choices.filter(choice => choice.kind === "ability" && choice.context === "spellcasting")).toEqual([
      expect.objectContaining({ key: "initiate-ability", count: 1, values: ["int", "wis", "cha"].map(value => expect.objectContaining({ value })) }),
    ]);
    expect(content.metadata.spellGroups?.map(group => group.abilityChoiceKey)).toEqual(Array(3).fill("initiate-ability"));
    expect(references.map(({ relation, target }) => [relation, target.key]).sort()).toEqual([
      "feat:magic initiate; cleric|xphb", "feat:magic initiate; druid|xphb", "feat:magic initiate; wizard|xphb", "feat:magic initiate|xphb",
    ].map(key => ["mention", key]));
  });

  // XGE p. 10: "The benefits are based on the environment you chose for your Storm Aura."
  test("Storm Soul and Raging Storm keep their own lists and are linked with Storm Aura, which decides them", () => {
    const linked = (name: string) => {
      const { content, references } = rows.get(`subclassFeature:${name}|xge`)!;
      return [content.choices.map(({ key, kind }) => [key, kind]), references.filter(({ relation }) => relation === "mention").map(({ target }) => target.key)];
    };
    const [aura, soul, raging] = ["storm aura|barbarian|phb|storm herald|xge|3", "storm soul|barbarian|phb|storm herald|xge|6", "raging storm|barbarian|phb|storm herald|xge|14"];
    expect(linked(aura)).toEqual([[["options-4", "catalog"]], [soul, raging].map(name => `subclassFeature:${name}|xge`)]);
    for (const name of [soul, raging]) expect(linked(name)).toEqual([[["options-2", "catalog"]], [`subclassFeature:${aura}|xge`]]);
  });

  // BGG p. 18: "a number of runes equal to half your proficiency bonus (rounded down)", in the table's thirteen spells.
  test("Rune Shaper asks a rune at 1, 9 and 17 and grants only Comprehend Languages outright", () => {
    const { metadata, choices } = rows.get("feat:rune shaper|bgg")!.content;
    const once = { groupId: "spells-1", daily: { uses: 1, per: "spell", recovery: "long" }, withSlot: true };
    expect(metadata.spellSuggestions).toEqual([expect.objectContaining({ name: "comprehend languages", spellGrant: once })]);
    const runes = choices.flatMap(choice => choice.kind === "spell" ? [choice] : []).sort((a, b) => (a.level ?? 1) - (b.level ?? 1));
    expect(runes.map(({ level, count, filter, spellGrant }) => [level, count, filter.names?.length, spellGrant])).toEqual([
      [undefined, 1, 13, once], [9, 1, 13, { ...once, levelBasis: "characterLevel" }], [17, 1, 13, { ...once, levelBasis: "characterLevel" }],
    ]);
    expect(choices).toContainEqual(expect.objectContaining({ kind: "ability", context: "spellcasting", values: ["int", "wis", "cha"].map(value => expect.objectContaining({ value })) }));
    expect(rows.get("background:rune carver|bgg")!.references).toContainEqual(expect.objectContaining({ relation: "grant", target: { kind: "feat", key: "feat:rune shaper|bgg" } }));
  });

  // AU p. 33: one use per Long Rest. EFA p. 45: one per Short or Long Rest. Both add "using any spell slots you have".
  test.each([
    ["feat:boon of magic school mastery|au", 8, "long"], ["feat:boon of siberys|efa", 13, "short"],
  ])("%s has one free cast in each of its %i packages, back on a %s rest", (key, packages, recovery) => {
    const { choices, metadata } = rows.get(key)!.content;
    const grants = [...choices, ...metadata.spellSuggestions ?? []].flatMap(entry => "spellGrant" in entry && entry.spellGrant?.terms?.kind === "limited" ? [entry.spellGrant] : []);
    expect(new Set(grants.map(grant => grant.groupId)).size).toBe(packages);
    expect(metadata.groups?.[0].alternatives.map(entry => entry.id)).toEqual(grants.map(grant => grant.groupId).sort((a, b) =>
      metadata.spellGroups!.findIndex(group => group.id === a) - metadata.spellGroups!.findIndex(group => group.id === b)));
    for (const grant of grants) {
      expect(grant).toEqual({ groupId: grant.groupId, terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery, per: "spell" }, withSlot: true });
    }
  });
});
