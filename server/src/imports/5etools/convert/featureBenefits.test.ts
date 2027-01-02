import { existsSync, readFileSync } from "node:fs";
import { statChangeTexts } from "shared/domain/dnd5e/statChange.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { pcUnarmedAttacks, type PcUnarmedRule } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import { poolCapacity } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcWithOptionMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcCalculatedSheet, PcClass, PcFeature, PcFeatureChoice, PcInventoryRow, PcOrigin } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { isFirearm } from "shared/domain/encounters/dnd5e/pcWeaponRules.js";
import { CHOICE_ALLOWANCES, REPEATABLE_OPTIONS } from "./choiceRules.js";
import { FEATURE_BENEFITS } from "./featureBenefits.js";
import { FIELD_CORRECTIONS } from "./fieldCorrections.js";
import { FEATURE_ROLLS } from "./featureRolls.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { buildItemImportPlan } from "./item-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The reviewed entries of featureBenefits.ts against the pinned 5etools records themselves, so a key that matches no
// record, or a grant that is not the printed one, fails. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it. Expected values are read from each record's printed text.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(filter = createSourceFilter({ exclude: [], includeReprinted: true })): PcCatalogImportRow[] {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  return buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
    psionics: read("psionics.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], filter).rows;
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
  "subclassFeature:training in war and song (bladesinging)|wizard|phb|bladesinging|tce|2|tce": [LIGHT, "skill:performance", "1 weapon *"],
  "subclassFeature:training in war and song|wizard|xphb|bladesinger|frhof|3|frhof": [
    ..."battleaxe,flail,longsword,morningstar,rapier,scimitar,shortsword,trident,war pick,warhammer,whip".split(",").map(name => `weapon:${name}`),
    "1 skill acrobatics/athletics/performance/persuasion",
  ],
  "species:dwarf (kaladesh)|psk": ["language:common", "language:dwarvish", "2 tool *!", "resistances:poison", "darkvision 60"],
  "lineage:keldon|human|phb|psd": ["skill:athletics", "language:keldon", "save:str", "1 skill * instead of skill-athletics"],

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

/** Everything one answer of a record's group gives, one line each. */
function answerGives({ content: { metadata, choices } }: PcCatalogImportRow, groupId: string, alternativeId: string): string[] {
  const of = ({ branch }: { branch?: { groupId: string; alternativeId: string } }) => branch?.groupId === groupId && branch.alternativeId === alternativeId;
  return [
    ...(metadata.defenses ?? []).filter(of).map(entry => `${entry.category}:${entry.value}${entry.conditionNote ? ` (${entry.conditionNote})` : ""}`),
    ...(metadata.senseEffects ?? []).filter(of).map(entry => `${entry.sense} ${entry.mode === "add" ? "+" : ""}${entry.distance}`),
    ...(metadata.walkingSpeeds ?? []).filter(of).map(({ mode }) => `${mode} as walking`),
    ...(metadata.proficiencies ?? []).filter(of).map(entry => `${entry.kind}:${entry.value}`),
    ...(metadata.saveSwaps ?? []).filter(of).map(({ from, to }) => `save ${to} instead of ${from}`),
    ...(metadata.speedBonus?.branches ?? []).filter(branch => of({ branch })).map(() => `+${metadata.speedBonus!.amount} ft. ${metadata.speedBonus!.modes.join()}`),
    ...(metadata.uses ?? []).filter(of).map(use => use.name),
    ...(metadata.changes ?? []).filter(of).flatMap(({ row }) => statChangeTexts([row])),
    ...Object.entries(metadata.unarmedBranches ?? {}).flatMap(([rule, branch]) => of({ branch }) ? [`attack ${rule}`] : []),
    ...(metadata.resources ?? []).filter(of).map(({ key, capacity, recovery }) =>
      `uses of ${key}: ${capacity.kind === "formula" ? `${capacity.ability} modifier, at least ${capacity.minimum}` : capacity.kind}, ${recovery.map(({ on, kind }) => `${kind} on ${on}`).join()}`),
    ...(metadata.spellcasting?.abilityBranches ?? []).filter(of).map(({ ability }) => `casts with ${ability}`),
    ...(metadata.spellLists ?? []).filter(list => metadata.spellGroups?.some(group => group.id === list.groupId && of(group)))
      .map(list => `picks from ${list.classes?.join(" and ")}`),
    ...choices.filter(of).map(choice => `${choice.kind}: ${choice.kind === "manual" ? choice.text : choice.label}`),
  ];
}

const nothing = (...names: string[]) => Object.fromEntries(names.map(name => [name, []]));
const noted = (types: string[], note: string) => Object.fromEntries(types.map(type => [type, [`resistances:${type.toLowerCase()} (${note})`]]));
const ELEMENTS = ["Acid", "Cold", "Fire", "Lightning", "Thunder"];
const REST = "(can change after a Short or Long Rest)";
const LONG_REST = "(can change after a Long Rest)";
const TERRAINS = nothing("Arctic", "Coast", "Desert", "Forest", "Grassland", "Mountain", "Swamp", "Underdark");
const ENEMIES = {
  ...nothing("Aberrations", "Beasts", "Celestials", "Constructs", "Dragons", "Elementals", "Fey", "Fiends", "Giants", "Monstrosities", "Oozes", "Plants", "Undead"),
  "Two humanoid races": ["manual: Name two races of humanoid, such as gnolls and orcs."],
};
const SEASONS = { [`Choose your season ${LONG_REST}`]: nothing("Autumn", "Winter", "Spring", "Summer") };
const LEGACY = { "Ancestral Legacy": {
  "Two skills": ["skill: Ancestral Legacy: choose 2 skills"], "Keep your earlier race's skills and climb, fly and swim speeds (keep or add them by hand)": [],
} };
const EARLY_ENHANCEMENTS = { "Manta Glide": [], "Nimble Climber": ["climb as walking"], "Underwater Adaptation": ["swim as walking"] };
const COMPANION = { [`Choose the beast's form ${LONG_REST}`]: nothing("Beast of the Land", "Beast of the Sea", "Beast of the Sky") };

const PHASES = "Choose your lunar phase (can change after a Long Rest, or from level 6 also as a Bonus Action for 1 Sorcery Point)";
const resisted = (types: string[], note?: string) => Object.fromEntries(types.map(type => [type, [`resistances:${type.toLowerCase()}${note ? ` (${note})` : ""}`]]));
const NOT_FORCE = ["Acid", "Bludgeoning", "Cold", "Fire", "Lightning", "Necrotic", "Piercing", "Poison", "Psychic", "Radiant", "Slashing", "Thunder"];
const DAMAGE_CHOICE = `Choose a damage type to resist ${REST}`;
/** AU p19-20: each benefit beside the Constitution saves (`con`) and as Potent Stone's second one. */
const auBenefits = (...con: string[]): Record<string, string[]> => Object.fromEntries(Object.entries({
  "Darkvision 60 ft., or 60 ft. more": "darkvision +60", "Speed +10 ft.": "+10 ft. walk",
  "Acid resistance": "resistances:acid", "Cold resistance": "resistances:cold", "Fire resistance": "resistances:fire",
  "Lightning resistance": "resistances:lightning", "Poison resistance": "resistances:poison", "Thunder resistance": "resistances:thunder",
}).map(([label, gives]) => [label, gives.startsWith("+10") ? [...con, gives] : [gives, ...con]]));

/** Record → each question its text asks → each answer → what the answer gives. */
const ASKED: Readonly<Record<string, Record<string, Record<string, string[]>>>> = {
  // C6c-4. DSotDQ p34-35; XPHB p162 and PHB p109; UA p1 (psionics); PHB p119 and AU p19-20.
  "subclassFeature:lunar embodiment|sorcerer|phb|lunar|dsotdq|1|dsotdq": { [PHASES]: nothing("Full Moon", "New Moon", "Crescent Moon") },
  "subclassFeature:lunar empowerment|sorcerer|phb|lunar|dsotdq|14|dsotdq":
    { [PHASES]: { "Full Moon": [], "New Moon": [], "Crescent Moon": ["resistances:necrotic", "resistances:radiant"] } },
  "subclassFeature:fiendish resilience|warlock|xphb|fiend|xphb|10|xphb": { [DAMAGE_CHOICE]: resisted(NOT_FORCE) },
  "subclassFeature:fiendish resilience|warlock|phb|fiend|phb|10|phb":
    { [DAMAGE_CHOICE]: resisted([...NOT_FORCE, "Force"].sort(), "Not against magical or silvered weapons") },
  "classFeature:strength of mind|mystic|uathemysticclass|4|uathemysticclass": { [`Choose a saving throw instead of Wisdom ${REST}`]: {
    Strength: ["save str instead of wis"], Dexterity: ["save dex instead of wis"], Constitution: ["save con instead of wis"],
    Charisma: ["save cha instead of wis"], "No swap": [],
  } },
  "subclassFeature:transmuter's stone|wizard|phb|transmutation|phb|6|phb": { "Choose your stone's benefit (can change when you cast a transmutation spell of level 1 or higher)": {
    "Darkvision 60 ft.": ["darkvision 60"], "Speed +10 ft. (while unencumbered)": ["+10 ft. walk"], "Constitution saving throws": ["save:con"],
    ...Object.fromEntries(ELEMENTS.map(type => [`${type} resistance`, [`resistances:${type.toLowerCase()}`]])),
    "Not carried": [],
  } },
  "subclassFeature:transmuter's stone|wizard|xphb|transmuter|au|3|au": {
    "Choose your stone's benefit (can change when you cast a Transmutation spell with a spell slot)": {
      ...auBenefits("save:con"), "Mighty Build": ["save:con"], "Tremorsense 30 ft.": ["tremorsense 30", "save:con"],
      "Constitution saving throws only": ["save:con"], "Not carried": [],
    },
    "Potent Stone: choose a second benefit": {
      ...auBenefits(), "Mighty Build": [], "Tremorsense 30 ft.": ["tremorsense 30"], "No second benefit": [],
    },
  },
  // TCE p144 and p146: the sidekicks' role, school and martial role.
  "class:spellcaster sidekick|tce": { "Choose the Spellcaster's role": {
    "Mage (Wizard spells)": ["casts with int", "picks from Wizard"],
    "Healer (Cleric and Druid spells)": ["casts with wis", "picks from Cleric and Druid"],
    "Prodigy (Bard and Warlock spells)": ["casts with cha", "picks from Bard and Warlock"],
  } },
  "classFeature:empowered spells|spellcaster sidekick|tce|14|tce": { "Choose one school of magic":
    nothing("Abjuration", "Conjuration", "Divination", "Enchantment", "Evocation", "Illusion", "Necromancy", "Transmutation") },
  "classFeature:martial role|warrior sidekick|tce|1|tce": { "Choose the warrior's martial role": {
    Attacker: ["Attack +2"], Defender: [],
  } },
  "subclassFeature:aspect of the wilds|barbarian|xphb|wild heart|xphb|6|xphb": { [`Choose an aspect ${LONG_REST}`]: {
    Owl: ["darkvision +60"], Panther: ["climb as walking"], Salmon: ["swim as walking"],
  } },
  "subclassFeature:bestial soul|barbarian|phb|beast|tce|6|tce": { [`Choose a benefit ${REST}`]: {
    "Swimming speed": ["swim as walking"], "Climbing speed": ["climb as walking"], "Extended jump": [],
  } },
  "subclassFeature:divine fury|barbarian|phb|zealot|xge|3|xge": { "Choose the damage type of your divine fury": nothing("Necrotic", "Radiant") },
  "subclassFeature:aura of elemental shielding|paladin|xphb|noble genies|frhof|7|frhof":
    { "Choose a damage type (can change at the start of each of your turns)": noted(ELEMENTS, AURA) },
  "optionalFeature:resistant armor|tce": { "Choose a damage type when you infuse the armor": noted(
    ["Acid", "Cold", "Fire", "Force", "Lightning", "Necrotic", "Poison", "Psychic", "Radiant", "Thunder"], "While wearing the infused armor and attuned to it") },
  "subclassFeature:dread allegiance|rogue|xphb|scion of the three|frhof|3|frhof": { [`Choose one of the Dead Three ${LONG_REST}`]: {
    "Bane (Minor Illusion)": ["resistances:psychic"], "Bhaal (Blade Ward)": ["resistances:poison"], "Myrkul (Chill Touch)": ["resistances:necrotic"],
  } },
  "subclassFeature:hunter's prey|ranger|xphb|hunter|xphb|3|xphb": { [`Choose an option ${REST}`]: {
    "Colossus Slayer": ["Damage +1d8 with a melee weapon or a ranged weapon, once a turn, against a creature that is missing Hit Points"], "Horde Breaker": [],
  } },
  "subclassFeature:defensive tactics|ranger|xphb|hunter|xphb|7|xphb": { [`Choose an option ${REST}`]: { "Escape the Horde": [], "Multiattack Defense": ["Multiattack Defense"] } },
  "subclassFeature:primal companion|ranger|xphb|beast master|xphb|3|xphb": COMPANION,
  "subclassFeature:primal companion|ranger|phb|beast master|phb|3|tce": COMPANION,
  "feat:elemental adept|xphb": { "Choose a damage type": nothing(...ELEMENTS) },
  "feat:elemental adept|phb": { "Choose a damage type": nothing(...ELEMENTS) },
  "classFeature:favored enemy|ranger|phb|1|phb": { "Choose a favored enemy": ENEMIES },
  "classFeature:natural explorer|ranger|phb|1|phb": { "Choose a favored terrain": TERRAINS },
  "classFeature:favored enemy and natural explorer improvements|ranger|phb|6|phb": { "Choose a favored terrain": TERRAINS, "Choose a favored enemy": ENEMIES },
  "classFeature:natural explorer improvement|ranger|phb|10|phb": { "Choose a favored terrain": TERRAINS },
  "classFeature:favored enemy improvement|ranger|phb|14|phb": { "Choose a favored enemy": ENEMIES },
  "subclassFeature:genie's vessel|warlock|phb|genie|tce|1|tce": { "Choose your vessel's form": {
    ...nothing("Oil lamp", "Urn", "Ring with a compartment", "Stoppered bottle", "Hollow statuette", "Ornate lantern"), "Another object": ["manual: Name the Tiny object."],
  } },
  "subclassFeature:vestige companion|warlock|xphb|vestige|au|3|au": { [`Choose the vestige's form ${LONG_REST}`]: nothing("Celestial", "Fiend", "Undead") },
  // MPMM p13, MTF p61: what each season adds to Fey Step is text.
  "species:eladrin|mpmm": SEASONS,
  "lineage:eladrin|elf|phb|mtf": SEASONS,
  // VRGR p16 and p20.
  "species:dhampir|vrgr": LEGACY,
  "species:reborn|vrgr": LEGACY,
  // GGR p20: the first of the three at level 1; at 5 another of them or one of the three below.
  "species:simic hybrid|ggr": { "Choose an animal enhancement": EARLY_ENHANCEMENTS, "Choose a second animal enhancement": {
    ...EARLY_ENHANCEMENTS, "Grappling Appendage": ["attack grapplingAppendage6"], Carapace: ["AC +1 without Heavy armor"],
    "Acid Spit": ["attack acidSpit", "uses of acid-spit: con modifier, at least 1, all on long"],
  } },
};
/** Record → its question that is an ordinary pick → what it offers. */
const PICKED: Readonly<Record<string, string[]>> = {
  "feat:planar wanderer|sato": [`Choose a damage type to resist ${LONG_REST}`, "1 proficiency resistances:acid,resistances:cold,resistances:fire"],
  "feat:zhentarim tactics|frhof": [`Choose a skill for Expertise ${LONG_REST}`, "1 expertise of 18 skills"],
  "subclassFeature:whispers of the dead|rogue|phb|phantom|tce|3|tce": [`Choose a skill or tool you lack ${REST}`, "1 of 18 skills and every tool, each untrained"],
  "subclassFeature:whispers of the dead|rogue|xphb|phantom|rhw|3|rhw": [`Choose a skill or tool you lack ${REST}`, "1 of 18 skills and every tool, each untrained"],
};
const CASTING = { "Spellcasting ability": "1 of int,wis,cha" };
/** Species record → every question it asks as an ordinary pick → how many of what, and whether each must be lacked. */
const SPECIES_PICKED: Readonly<Record<string, Record<string, string>>> = {
  // The save DC's ability: chosen once with the species.
  "species:kender|dsotdq": { "Ability for the save DC of Taunt": "1 of int,wis,cha", "Choose skill proficiencies": "1 of skill" },
  "species:tauren|wow": { "Ability for the save DC of your lineage's trait": "1 of str,con,wis" },
  "species:eladrin|mpmm": { "Ability for the save DC of Fey Step": "1 of int,wis,cha", [`Trance: choose 2 weapons or tools you lack ${LONG_REST}`]: "2 of weapon,tool, untrained" },
  "species:sea elf|mpmm": { [`Trance: choose 2 weapons or tools you lack ${LONG_REST}`]: "2 of weapon,tool, untrained" },
  "species:shadar-kai|mpmm": { [`Trance: choose 2 weapons or tools you lack ${LONG_REST}`]: "2 of weapon,tool, untrained" },
  "species:astral elf|aag": { ...CASTING, [`Trance: choose a skill ${LONG_REST}`]: "1 of skill", [`Trance: choose a weapon or tool ${LONG_REST}`]: "1 of weapon,tool" },
  "species:githyanki|mpmm": { ...CASTING, [`Astral Knowledge: choose a skill ${LONG_REST}`]: "1 of skill", [`Astral Knowledge: choose a weapon or tool ${LONG_REST}`]: "1 of weapon,tool" },
  "species:kalashtar|efa": { [`Choose a skill ${LONG_REST}`]: "1 of skill" },
  "species:khoravar|efa": { ...CASTING, [`Choose a skill or tool ${LONG_REST}`]: "1 of skill,tool" },
};
const LANGUAGE_ASKED = [1, 6, 14].map(level => Object.keys(ASKED).find(key => key.startsWith("classFeature:favored enemy") && key.endsWith(`|${level}|phb`))!);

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

  // TCE p79, Eldritch Adept: "Your spellcasting ability for the invocation is Intelligence, Wisdom, or Charisma".
  test("an invocation that casts or has a save DC asks its ability outside a class, and no other one does", () => {
    const asks = (name: string) => rows.get(`optionalFeature:${name}`)!.content.choices.flatMap(choice =>
      choice.key === "invocation-ability" && choice.kind === "ability" ? choice.values.map(value => value.value) : []);
    for (const name of ["armor of shadows|xphb", "beast speech|phb", "thief of five fates|phb", "pact of the tome|xphb", "investment of the chain master|tce"]) {
      expect([name, asks(name)]).toEqual([name, ["int", "wis", "cha"]]);
    }
    for (const name of ["eldritch mind|xphb", "agonizing blast|phb", "devil's sight|xphb", "pact of the blade|xphb", "resistant armor|tce"]) expect([name, asks(name)]).toEqual([name, []]);
    // The class's own ability stays beside the question: a Warlock's Pact of the Chain is not asked and casts with it.
    const { kind, name, content: { metadata, choices } } = rows.get("optionalFeature:pact of the chain|xphb")!;
    expect(metadata.spellGroups).toMatchObject([{ ability: "cha", abilityChoiceKey: "invocation-ability" }]);
    expect(validatePcCatalogOption({ kind, name, description: "Rules.", metadata, choices } as never)).toMatchObject({ ok: true });
  });

  describe.each([["every printing", true, 34, 4, 9], ["the default selection", false, 22, 3, 9]] as const)("choices found only in the text, %s", (_name, reprinted, asked, picked, species) => {
    const selected = existsSync(data) ? new Map((reprinted ? pinnedRows() : pinnedRows(createSourceFilter())).map(row => [row.key, row])) : new Map<string, PcCatalogImportRow>();

    test("each asks its question, and each answer gives its own benefit alone", () => {
      const read = Object.keys(ASKED).filter(key => selected.has(key)).map(key => {
        const row = selected.get(key)!;
        return [key, Object.fromEntries((row.content.metadata.groups ?? []).map(group =>
          [group.label, Object.fromEntries(group.alternatives.map(({ id, label }) => [label, answerGives(row, group.id, id)]))]))] as const;
      });
      expect(read).toHaveLength(asked);
      expect(Object.fromEntries(read)).toEqual(Object.fromEntries(Object.entries(ASKED).filter(([key]) => selected.has(key))));
      // An answer says it gives nothing exactly when it does.
      for (const [key] of read) for (const group of selected.get(key)!.content.metadata.groups!) for (const { id, textOnly } of group.alternatives) {
        expect([key, id, textOnly ?? false]).toEqual([key, id, answerGives(selected.get(key)!, group.id, id).length === 0]);
      }
    });

    test("the ones that are a pick offer what the book lets the player take", () => {
      const read = Object.keys(PICKED).filter(key => selected.has(key)).map(key => {
        const choice = selected.get(key)!.content.choices.find(({ label }) => label === PICKED[key][0]);
        if (!choice || (choice.kind !== "proficiency" && choice.kind !== "expertise")) return [key, []];
        const { kind, count, label, values } = choice;
        const lacking = values.every(value => value.eligibility === "untrained") && values.filter(value => value.category === "skill").length === 18
          && values.filter(value => value.category === "tool").length > 30;
        return [key, [label, lacking ? `${count} of 18 skills and every tool, each untrained` : kind === "expertise" ? `${count} expertise of ${values.length} skills`
          : `${count} ${kind} ${values.map(({ value }) => value).join()}`]];
      });
      expect(read).toHaveLength(picked);
      expect(Object.fromEntries(read)).toEqual(Object.fromEntries(Object.entries(PICKED).filter(([key]) => selected.has(key))));
    });

    test("a species' save DC ability and until-next-rest training are ordinary picks", () => {
      const read = Object.keys(SPECIES_PICKED).filter(key => selected.has(key)).map(key => [key, Object.fromEntries(selected.get(key)!.content.choices.flatMap(choice => {
        if (choice.kind !== "ability" && choice.kind !== "skill" && choice.kind !== "proficiency") return [];
        // The 2014 substitute for a fixed skill or tool (C14-6) is not a pick of the species' text.
        if (choice.kind === "proficiency" && choice.substituteFor) return [];
        if (choice.kind === "proficiency" && choice.values.every(({ value }) => value.startsWith("language:"))) return [];
        const of = choice.kind === "ability" ? choice.values.map(({ value }) => value) : choice.kind === "skill" ? ["skill"] : [...new Set(choice.values.map(({ category }) => category))];
        const lacking = choice.kind === "proficiency" && choice.values.every(({ eligibility }) => eligibility === "untrained");
        return [[choice.label, `${choice.count} of ${of.join()}${lacking ? ", untrained" : ""}`]];
      }))]);
      expect(read).toHaveLength(species);
      expect(Object.fromEntries(read)).toEqual(SPECIES_PICKED);
      // Whole lists: every skill, and the weapons and tools of the book's edition.
      const values = (key: string, choice: string) => selected.get(key)!.content.choices.flatMap(entry => entry.key === choice && (entry.kind === "skill" || entry.kind === "proficiency") ? entry.values.map(({ value }) => value) : []);
      expect(values("species:kalashtar|efa", "skill-1")).toHaveLength(18);
      const trance = values("species:astral elf|aag", "trance-1");
      expect([trance.filter(value => value.startsWith("weapon:")).length, trance.includes("weapon:longsword"), trance.includes("weapon:musket"), trance.includes("tool:thieves-tools")]).toEqual([37, true, false, true]);
    });

    test("Simic Hybrid's second enhancement opens at level 5 without the first one", () => {
      const groups = selected.get("species:simic hybrid|ggr")!.content.metadata.groups!;
      expect(groups.map(({ id, level, except }) => [id, level, except])).toEqual([["enhancement-1", undefined, undefined], ["enhancement-5", 5, "enhancement-1"]]);
    });

    test("no option is invalid, and a repeated type, enemy or terrain is one shared question", () => {
      for (const key of [...Object.keys(ASKED), ...Object.keys(PICKED), ...Object.keys(SPECIES_PICKED)].filter(key => selected.has(key))) {
        const { kind, name, level, content: { metadata, choices } } = selected.get(key)!;
        expect([key, validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata, choices: choices.filter(choice => choice.kind !== "lineage") } as never)]).toMatchObject([key, { ok: true }]);
      }
      const shared = Object.keys(ASKED).filter(key => selected.has(key)).flatMap(key => (selected.get(key)!.content.metadata.groups ?? []).filter(group => group.distinct).map(group => group.id));
      expect([...new Set(shared)].sort()).toEqual(reprinted ? ["elemental-adept", "favored-enemy", "favored-terrain"] : ["elemental-adept"]);
    });

    test("Dread Allegiance grants the god's Intelligence cantrip without another question on the subclass", () => {
      const scion = selected.get("subclass:scion of the three|rogue|xphb|frhof")!.content;
      const dread = selected.get("subclassFeature:dread allegiance|rogue|xphb|scion of the three|frhof|3|frhof")!.content;
      expect([...scion.choices, ...dread.choices]).toEqual([]);
      expect(scion.metadata.spellSuggestions).toBeUndefined();
      const { spellGroups, spellSuggestions } = dread.metadata;
      expect(spellSuggestions?.map(({ name, source, mode, spellGrant }) => {
        const group = spellGroups?.find(entry => entry.id === spellGrant?.groupId);
        return [group?.branch?.alternativeId, name, source, mode, group?.ability];
      })).toEqual([
        ["bane-minor-illusion", "Minor Illusion", "XPHB", "innate", "int"],
        ["bhaal-blade-ward", "Blade Ward", "XPHB", "innate", "int"],
        ["myrkul-chill-touch", "Chill Touch", "XPHB", "innate", "int"],
      ]);
    });
  });

  test("a favored enemy comes with one language, asked at 1, 6 and 14", () => {
    for (const key of LANGUAGE_ASKED) expect(picksOf(rows.get(key)!)["language-1"]).toMatch(/^1 of language:/);
  });

  test("the Armor Class rules of features, feats and the Taunka", () => {
    const vitals = (key: string) => {
      const { changes, armorFormulas, mediumArmorDexterity } = rows.get(key)!.content.metadata;
      return { ...(changes ? { changes } : {}), ...(armorFormulas ? { formula: armorFormulas.map(({ base, abilities, armor, shield }) => [base, ...abilities, armor, shield].join(" ")) } : {}),
        ...(mediumArmorDexterity ? { mediumArmorDexterity } : {}) };
    };
    const always = { changes: [{ row: { kind: "add", to: "ac", amount: 1 } }] };
    const judged = (when: string) => ({ changes: [{ row: { kind: "add", to: "ac", amount: 1, when } }] });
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
      // What the hands hold is for the player to judge.
      "feat:dual wielder|phb": judged("with a melee weapon in each hand"), "feat:revenant blade|erlw": judged("with a double-bladed scimitar in both hands"),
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
      "optionalFeature:pact of the blade|xphb": "pactBlade", "optionalFeature:pact of the blade|phb": "pactBlade2014",
      "optionalFeature:improved pact weapon|xge": "improvedPactWeapon",
      // XGE p55 and TCE p48: the two marks in the attack list.
      "subclassFeature:hex warrior|warlock|phb|hexblade|xge|1|xge": "hexWarrior",
      "classFeature:dedicated weapon|monk|phb|2|tce": "dedicatedWeapon",
    });
  });

  // TCE p20-23 and p44-45: the item each goes on, "requires attunement", and the numbers of its text.
  test("the infusions and runes that belong to one item, and no other record", () => {
    const ruled = [...rows].flatMap(([key, { kind, name, content: { metadata, choices } }]) => {
      if (!metadata.itemPick) return [];
      expect(validatePcCatalogOption({ kind, name, description: "Rules.", metadata, choices } as never)).toMatchObject({ ok: true });
      const { bond, items, attunement, bonus, speed, attack, toolExpertise, resistances } = metadata.itemPick;
      return [[key.replace("optionalFeature:", ""), [
        `${bond} on ${items.join("/")}`, attunement && "attuned", bonus && `+${bonus.amount} ${bonus.to}${bonus.raised ? `, +${bonus.raised.amount} from ${bonus.raised.level}` : ""}`,
        speed && `${speed} ft.`, attack && `${attack.name} ${attack.count}d${attack.sides} ${attack.type} ${attack.range}`,
        toolExpertise && "tools", resistances?.join(),
      ].filter(Boolean).join("; ")]];
    });
    expect(Object.fromEntries(ruled)).toEqual({
      "enhanced defense|tce": "infusion on armor/shield; +1 armorClass, +2 from 10",
      "enhanced weapon|tce": "infusion on weapon; +1 weapon, +2 from 10",
      "enhanced arcane focus|tce": "infusion on rodStaffWand; attuned; +1 spellAttack, +2 from 10",
      "repeating shot|tce": "infusion on ammunitionWeapon; attuned; +1 weapon",
      "radiant weapon|tce": "infusion on weapon; attuned; +1 weapon",
      "returning weapon|tce": "infusion on thrownWeapon; +1 weapon",
      "repulsion shield|tce": "infusion on shield; attuned; +1 armorClass",
      "arcane propulsion armor|tce": "infusion on armor; attuned; 5 ft.; Gauntlets 1d8 force 20/60 ft.",
      "fire rune|tce": "rune on object; tools",
      "hill rune|tce": "rune on object; poison",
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
      "species:naga|psa": "bite4,constrict6", "species:simic hybrid|ggr": "grapplingAppendage6,acidSpit", "species:satyr|mpmm": "ram6", "species:satyr|mot": "ram4",
      "species:tabaxi|mpmm": "claws6", "species:tabaxi|vgm": "claws4", "species:tortle|mpmm": "claws6", "species:tortle|ttp": "claws4",
      "subclassFeature:dreadnaught|artificer|efa|armorer|efa|3|efa": "forceDemolisher", "subclassFeature:guardian|artificer|efa|armorer|efa|3|efa": "thunderPulse",
      "subclassFeature:infiltrator|artificer|efa|armorer|efa|3|efa": "lightningLauncher",
      "subclassFeature:thunder gauntlets|artificer|tce|armorer|tce|3|tce": "thunderGauntlets",
      "subclassFeature:lightning launcher|artificer|tce|armorer|tce|3|tce": "lightningLauncher2020",
      "species:tauren|wow": "horns6", "lineage:tauren; highmountain lineage|tauren|wow|wow": "horns6",
      "lineage:tauren; mulgore lineage|tauren|wow|wow": "horns6", "lineage:tauren; taunka lineage|tauren|wow|wow": "horns6",
    });
  });

  // Every record whose text gives more attacks to the Attack action with any weapon, or with the pact weapon. The levels
  // are where the number changes. "One additional attack" for a turn, a form or a target stays text.
  test("the attacks per Attack action, and no other record", () => {
    const attacksOf = (from: Map<string, PcCatalogImportRow>) => [...from].flatMap(([key, { content: { metadata: { attacksByLevel: table, pactWeaponAttacks: pact } } }]) => [
      ...table ? [[key, table.flatMap((attacks, index) => attacks === (table[index - 1] ?? 1) ? [] : [`${attacks}@${index + 1}`]).join()]] : [],
      ...pact ? [[key, `pact ${pact}`]] : [],
    ]);
    const counted = attacksOf(rows);
    expect(Object.fromEntries(counted)).toEqual({
      ...Object.fromEntries(["barbarian", "monk", "paladin", "ranger"].flatMap(name => ["phb", "xphb"].map(book => [`classFeature:extra attack|${name}|${book}|5|${book}`, "2@5"]))),
      "classFeature:extra attack|fighter|phb|5|phb": "2@5,3@11,4@20", "classFeature:extra attack (2)|fighter|phb|11|phb": "3@11", "classFeature:extra attack (3)|fighter|phb|20|phb": "4@20",
      "classFeature:extra attack|fighter|xphb|5|xphb": "2@5", "classFeature:two extra attacks|fighter|xphb|11|xphb": "3@11", "classFeature:three extra attacks|fighter|xphb|20|xphb": "4@20",
      "classFeature:extra attack|warrior sidekick|tce|6|tce": "2@6,3@15", "classFeature:extra attack improvement|warrior sidekick|tce|15|tce": "3@15",
      "subclassFeature:extra attack|artificer|efa|armorer|efa|5|efa": "2@5", "subclassFeature:extra attack|artificer|efa|battle smith|efa|5|efa": "2@5",
      "subclassFeature:extra attack|artificer|tce|armorer|tce|5|tce": "2@5", "subclassFeature:extra attack|artificer|tce|battle smith|tce|5|tce": "2@5",
      "subclassFeature:extra attack|bard|phb|valor|phb|6|phb": "2@6", "subclassFeature:extra attack|bard|phb|swords|xge|6|xge": "2@6", "subclassFeature:extra attack|bard|xphb|valor|xphb|6|xphb": "2@6",
      "subclassFeature:extra attack|wizard|phb|bladesinging|tce|6|tce": "2@6", "subclassFeature:extra attack|wizard|xphb|bladesinger|frhof|6|frhof": "2@6",
      "optionalFeature:thirsting blade|phb": "pact 2", "optionalFeature:thirsting blade|xphb": "pact 2", "optionalFeature:devouring blade|xphb": "pact 3",
    });
    // The default selection leaves out the ten that a later book reprints, and gives the others the same numbers.
    const reprinted = /\|phb\|(?:5|11|20)\|phb$|valor\|phb|bladesinging\|tce|thirsting blade\|phb$/;
    expect(attacksOf(new Map(pinnedRows(createSourceFilter()).map(row => [row.key, row])))).toEqual(counted.filter(([key]) => !reprinted.test(key)));
    expect(counted.filter(([key]) => reprinted.test(key))).toHaveLength(10);
    // A new printing of the rule must be reviewed too.
    const printed = [...rows].filter(([, { content }]) => /attack (?:twice|three times|four times),? (?:instead of|rather than) once|attack (?:three|four) times whenever/i.test(JSON.stringify(content.sections))).map(([key]) => key);
    expect(printed.filter(key => !counted.some(([name]) => name === key))).toEqual([]);
    expect(printed.length).toBeGreaterThan(20);
    // The World of Warcraft classes give the 2024 records.
    const given = (key: string) => rows.get(key)!.references.flatMap(({ relation, target }) => relation === "progression" && target.key.includes("extra attack") ? [target.key.split("|")[1]] : []);
    expect(["death knight", "demon hunter", "hunter", "shaman", "warrior"].map(name => given(`class:${name}|wow`))).toEqual([["paladin"], ["ranger"], ["ranger"], ["barbarian"], ["fighter", "fighter", "fighter"]]);
  });

  test("each natural attack's die and damage type are the ones its record prints", () => {
    const lineOf = (rule: PcUnarmedRule) => pcUnarmedAttacks(new Map([[rule, 0]]), {
      rows: [], weaponRules: new Set(), abilities: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 }, armor: false, shield: false, simpleWeapons: true })[0];
    const natural = [...rows].filter(([key, row]) => /^(?:species|lineage):|dragon hide|soul knife/.test(key) && row.content.metadata.unarmedRules);
    expect(natural).toHaveLength(31);
    for (const [key, { content }] of natural) {
      const text = JSON.stringify(content).toLowerCase();
      for (const rule of content.metadata.unarmedRules!) {
        // Acid Spit's dice are counted by level: the record prints 2d10, the die here is one of them.
        const { dice, type } = lineOf(rule).damage[0];
        expect([key, text.includes(type), !dice || text.includes(`${rule === "acidSpit" ? 2 : 1}d${dice.sides}`)]).toEqual([key, true, true]);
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

  test("every printed slot or points for a spent use is sold at its price, or by the class's own controls", () => {
    // A sentence that ties a payment to a use, then the price in it: a Pact Magic slot, one level, a level or higher, any slot, or points.
    const sentence = /(?:unless|until|restore|regain|again|no uses)[^.]*?\b(?:expend|spend)|\b(?:expend|spend)[^.]*?(?:\bto restore|\bto regain one expended use|\bto use this feature again)|by expending/i;
    const price = /(?:expend(?:ing)?|spend) (?:an? |one )?(?:(?<pact>Pact Magic )spell slot|level (?<from>\d)\+ spell slot|level (?<only>\d) spell slot|(?<older>\d)(?:st|nd|rd|th)[- ]level spell slot|spell slot of (?<old>\d)(?:st|nd|rd|th) level or higher|(?<any>spell slot)|(?<amount>\d+) (?<points>sorcery|ki) points)/i;
    const printed = new Map([...rows].flatMap(([key, { content }]) => {
      const text = content.sections.map(section => section.text).join(" ").replace(/\s+/g, " ");
      const found = text.split(/(?<=[.!?]) /).filter(line => sentence.test(line)).flatMap(line => {
        const { pact, from, only, older, old, any, amount, points } = price.exec(line)?.groups ?? {};
        const again = !/restore|regain/i.test(line);
        return pact ? [["pact", again]] : from ?? old ? [[`${from ?? old}+`, again]] : only ?? older ? [[only ?? older, again]] : any ? [["1+", again]] : points ? [[`${amount} ${points.toLowerCase()}-points`, again]] : [];
      });
      return found.length ? [[key, found.map(String).sort()] as const] : [];
    }));
    const sold = [...rows].flatMap(([key, { content: { metadata: { useRestores } } }]) => useRestores ? [[key, [...new Set(useRestores.map(({ price: cost, again }) => String([
      cost.kind === "pact" ? "pact" : cost.kind === "points" ? `${cost.amount} ${cost.resourceKey}` : `${cost.level}${cost.exact ? "" : "+"}`, !!again])))].sort()] as const] : []);
    expect(sold.map(([key]) => [key, printed.get(key)])).toEqual(sold);
    expect(sold).toHaveLength(35);
    // A payment for the next use takes that use's time: from the use itself, or from the row where the feature has none.
    const untimed = [...rows].flatMap(([key, { content: { metadata: { useRestores, uses } } }]) => (useRestores ?? [])
      .filter(({ again, takes, resourceKey }) => again && !takes && !uses?.some(({ cost, timing }) => timing && cost?.pool === resourceKey)).map(() => key));
    expect(untimed).toEqual([]);
    const own = [...printed.keys()].filter(key => !sold.some(([name]) => name === key)).map(key => key.slice(key.indexOf(":") + 1).split("|").filter((_, index, all) => index < 2 || index === all.length - 1).join("|"));
    // Creates something, heals, or is a casting price: no spent use comes back. Or the class has its own control for it.
    expect(own.sort()).toEqual([
      "arcane ward|wizard|xphb", "breath of the dragon|monk|ftd", "combat wild shape|druid|phb", "dispelling recovery|cleric|au", "distant transposition|wizard|au",
      "drake companion|ranger|ftd", "drake's breath|ranger|ftd", "eldritch cannon|artificer|efa", "eldritch cannon|artificer|tce", "empowered spells|spellcaster sidekick|tce",
      "experimental elixir|artificer|tce", "eyes of the dark|sorcerer|xge", "favored enemy|ranger|xphb", "frozen haunt|ranger|frhof", "illusory self|wizard|xphb",
      "master transmuter|wizard|au", "moonlight step|druid|xphb", "mystic focus|monk|au", "psionic sorcery|sorcerer|tce", "psionic sorcery|sorcerer|xphb",
      "reanimated companion|artificer|rhw", "signature spells|wizard|phb", "sorcery incarnate|sorcerer|xphb", "splintered summons|wizard|au", "steps of the fey|warlock|xphb",
      "wild resurgence|druid|xphb",
    ]);
  });

  // PHB p99 and XPHB p140, Creating Spell Slots; AU p12, Mystic Focus. The table is read from the record, not repeated here.
  test("spell slots convert to and from points at the printed prices, for these four features alone", () => {
    const converting = [...rows.values()].filter(row => row.content.metadata.slotConversion);
    expect(converting.map(row => [row.key, row.content.metadata.slotConversion!.resourceKey, row.content.metadata.slotConversion!.slot]).sort()).toEqual([
      ["classFeature:flexible casting|sorcerer|phb|2|phb", "sorcery-points", "create"],
      ["classFeature:font of magic|sorcerer|xphb|2|xphb", "sorcery-points", "create"],
      ["subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass", "psi-points", "create"],
      ["subclassFeature:mystic focus|monk|xphb|mystic arts|au|6|au", "focus-points", "recover"],
    ]);
    // What each way takes of a turn, where the text says so.
    expect(converting.flatMap(row => row.content.metadata.slotConversion!.takes ?? [])).toHaveLength(3);
    const takes = (key: string) => rows.get(key)!.content.metadata.slotConversion!.takes;
    expect([takes("classFeature:font of magic|sorcerer|xphb|2|xphb"), takes("classFeature:flexible casting|sorcerer|phb|2|phb")])
      .toEqual([{ slot: "bonus" }, { slot: "bonus", points: "bonus" }]);
    const costs = (key: string) => rows.get(key)!.content.metadata.slotConversion!.costs.map((cost, index) => [index + 1, cost.points, ...(cost.level ? [cost.level] : [])]);
    const file = JSON.parse(readFileSync(join(data, "class/class-sorcerer.json"), "utf8")) as { classFeature: { name: string; source: string }[] };
    const table = (name: string, source: string) => {
      const found: number[][] = [];
      JSON.stringify(file.classFeature.find(entry => entry.name === name && entry.source === source), (_, value: unknown) => {
        if (value && typeof value === "object" && "type" in value && value.type === "table" && "rows" in value) found.push(...(value.rows as unknown[][]).map(row => row.map(cell => parseInt(String(cell), 10))));
        return value;
      });
      return found;
    };
    expect(costs("classFeature:flexible casting|sorcerer|phb|2|phb")).toEqual(table("Flexible Casting", "PHB"));
    expect(costs("classFeature:font of magic|sorcerer|xphb|2|xphb")).toEqual(table("Font of Magic", "XPHB"));
    // UA Mystic p8: the printed prices, with the class levels whose psi limit (5 at Mystic 6, 6 at 7, 7 at 9) reaches them.
    const dabbler = "subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass";
    expect(costs(dabbler)).toEqual([[1, 2], [2, 3], [3, 5], [4, 6, 7], [5, 7, 9]]);
    expect(rows.get(dabbler)!.content.choices).toMatchObject([{ kind: "spell", count: 3, mode: "prepared",
      filter: { levels: [1, 2, 3], classes: ["Wizard"] }, spellGrant: { withSlot: true } }]);
    expect(rows.get(dabbler)!.content.metadata.spellGroups?.[0]).not.toHaveProperty("ability");
    expect(costs("subclassFeature:mystic focus|monk|xphb|mystic arts|au|6|au")).toEqual([[1, 2, 6], [2, 3, 7], [3, 5, 13], [4, 6, 19]]);
  });

  test("a base weapon is a firearm for the sheet exactly where its record says so", () => {
    // Base weapons and their property definitions all come from the same file.
    const base: unknown = JSON.parse(readFileSync(join(data, "items-base.json"), "utf8"));
    const { records, failures } = buildItemImportPlan({ items: {}, base, variants: {} });
    expect(failures).toEqual([]);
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

  test("the MTF githyanki's skill or tool offers the 2014 tools, both vehicles among them", () => {
    // MTF p96 is a 2014 book; the 2014 tools table ends in "Vehicles (land or water)" (PHB p154).
    const pick = Object.values(picksOf(rows.get("lineage:githyanki|gith|mtf|mtf")!)).find(text => text.includes("tool:"))!;
    expect(pick).toContain("tool:vehicles-land");
    expect(pick).toContain("tool:vehicles-water");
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
    // Common and Goblin: the half-orc's Orc goes, with Menacing's skill and the Relentless Endurance the mark writes over.
    expect(metadata("lineage:variant; mark of finding|half-orc|phb|erlw")).toMatchObject({
      proficiencies: [{ value: "goblin" }], replacesParentGrants: ["skill-intimidation", "language-orc", "resource-relentless-endurance"],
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

  // Each reviewed record prints that it can be taken again, and no other option or feat does.
  test("the repeatable flag is on exactly the options whose text says so", () => {
    const printed = [...rows.values()].filter(row => (row.kind === "feat" || row.kind === "optionalFeature")
      && /Repeatable|(select|learn) this (feat|infusion) multiple times/.test(JSON.stringify(row.upstream))
      && !row.key.startsWith("feat:magic initiate; ")).map(row => row.key).sort();
    expect([...REPEATABLE_OPTIONS].sort()).toEqual(printed);
    expect([...rows.values()].filter(row => row.content.metadata.repeatable).map(row => row.key).sort()).toEqual(printed);
  });

  test("every reviewed exchange line reaches a choice of its record, and the record stays valid", () => {
    for (const [key, rules] of CHOICE_ALLOWANCES) {
      const { choices, metadata } = rows.get(key)!.content;
      const lines = [...choices, ...metadata.groups ?? []].flatMap(choice => choice.allowances ?? []);
      for (const { text } of rules) expect(lines.map(line => `${key}: ${line.text}`)).toContain(`${key}: ${text}`);
    }
    // The Mystic's text prints a swap for disciplines, none for talents.
    expect(rows.get("class:mystic|uathemysticclass")!.content.choices.flatMap(choice =>
      choice.kind === "optionalFeature" && choice.allowances ? choice.filter.families : [])).not.toContain("PSI:T");
    expect(rows.get("feat:boon of magic school mastery|au")!.content.metadata.groups).toEqual([expect.objectContaining({ id: "spell-package", distinct: true })]);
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

/** What one record's bonus gives a sheet of `level` with these scores, as the parts the owners add to each number. */
function sheetWith(row: PcCatalogImportRow, level: number, scores: Partial<Record<PcAbility, number>> = {}, attuned = 0, choices: PcFeatureChoice[] = []) {
  const entity: DnD5eEntityDetails = {
    templateId: 1, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 10, speeds: { walk: 30 },
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...scores }, source: "homebrew", imported: false, locallyEdited: false,
  };
  const feature: PcFeature = {
    id: "f" as PcFeature["id"], name: row.name, category: "class", choices, paragraphs: [],
    source: pcWithOptionMarks({ name: row.name, catalogId: 1 }, { id: 1, kind: row.kind, metadata: row.content.metadata, choices: row.content.choices } as PcCatalogOptionDetail),
  };
  const classes = [{ id: "c" as never, origin: { name: "Test" }, level, hitDie: 8 as const }];
  const items: PcInventoryRow[] = Array.from({ length: attuned }, (_, index) =>
    ({ rowId: `item-${index}`, name: "Ring", quantity: 1, copy: { attuned: true } }) as PcInventoryRow);
  return calculatePcSheet(entity, { ...initialPcBuild(entity), classes, features: [feature] }, initialPcPlayState(), items);
}

/** Every number the owners add to, by name. */
function added(sheet: PcCalculatedSheet): Record<string, number> {
  const numbers = [
    ...Object.entries(sheet.saves).map(([key, value]) => [`${key} save`, value.card.total - value.card.own] as const),
    ...Object.entries(sheet.skills).map(([key, value]) => [key, value.card.total - value.card.own] as const),
    ["initiative", sheet.initiative.card.total - sheet.initiative.card.own] as const,
    ["passive", sheet.passivePerception.total - 10 - Number(sheet.skills.perception.total)] as const,
  ];
  return Object.fromEntries(numbers.filter((entry): entry is readonly [string, number] => !!entry[1]));
}

const SAVES = (amount: number) => Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"].map(key => [`${key} save`, amount]));
const CHARISMA_SKILLS = (amount: number) => Object.fromEntries(["deception", "intimidation", "performance", "persuasion"].map(key => [key, amount]));

describe.skipIf(!existsSync(data))("bonuses to saves, checks, initiative and passive scores, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const row = (key: string) => rows.get(key)!;
  const persuasion: PcFeatureChoice[] = [{ key: "skill-1", selections: [{ key: "persuasion", label: "Persuasion" }] }];

  test("every entry is on a pinned record, and the record stays valid", () => {
    for (const [key, bonuses] of Object.entries(FEATURE_ROLLS)) {
      const found = rows.get(key);
      expect([key, found?.content.metadata.changes]).toEqual([key, expect.arrayContaining(bonuses.map(row => ({ row })))]);
      expect(validatePcCatalogOption({
        kind: found!.kind, name: found!.name, description: "Rules.", level: found!.level, metadata: found!.content.metadata, choices: found!.content.choices,
      } as never)).toMatchObject({ ok: true });
    }
  });

  // [key, level, scores, what it adds]. A modifier of 0 or less shows the printed minimum, or nothing without one.
  test.each<[string, number, Partial<Record<PcAbility, number>>, Record<string, number>]>([
    ["classFeature:aura of protection|paladin|xphb|6|xphb", 6, { cha: 16 }, SAVES(3)],
    ["classFeature:aura of protection|paladin|xphb|6|xphb", 6, { cha: 10 }, SAVES(1)],
    ["classFeature:aura of protection|paladin|phb|6|phb", 6, { cha: 8 }, SAVES(1)],
    ["classFeature:aura of protection|paladin|phb|6|phb", 8, { cha: 18 }, SAVES(4)],
    ["subclassFeature:hungering might|ranger|xphb|hollow warden|rhw|7|rhw", 7, { wis: 16 }, { "con save": 3 }],
    ["subclassFeature:hungering might|ranger|xphb|hollow warden|rhw|7|rhw", 7, { wis: 8 }, { "con save": 1 }],
    ["subclassFeature:dread ambusher|ranger|phb|gloom stalker|xge|3|xge", 3, { wis: 14 }, { initiative: 2 }],
    ["subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb", 3, { wis: 14 }, { initiative: 2 }],
    ["subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb", 3, { wis: 8 }, {}],
    ["subclassFeature:temporal awareness|wizard|phb|chronurgy|egw|2|egw", 3, { int: 17 }, { initiative: 3 }],
    ["subclassFeature:tactical wit|wizard|phb|war|xge|2|xge", 3, { int: 17 }, { initiative: 3 }],
    ["subclassFeature:tactical wit|wizard|phb|war|xge|2|xge", 3, { int: 8 }, {}],
    ["subclassFeature:rakish audacity|rogue|phb|swashbuckler|xge|3|xge", 3, { cha: 14 }, { initiative: 2 }],
    ["subclassFeature:rakish audacity|rogue|xphb|swashbuckler|wow|3|wow", 3, { cha: 14 }, { initiative: 2 }],
    ["subclassFeature:rakish audacity|rogue|xphb|swashbuckler|wow|3|wow", 3, { cha: 8 }, {}],
    ["subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce", 7, {}, { initiative: 3 }],
    ["subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce", 9, {}, { initiative: 4 }],
    ["subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce", 13, {}, { initiative: 5 }],
    ["subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce", 17, {}, { initiative: 6 }],
    ["subclassFeature:otherworldly glamour|ranger|phb|fey wanderer|tce|3|tce", 3, { wis: 15 }, CHARISMA_SKILLS(2)],
    ["subclassFeature:otherworldly glamour|ranger|xphb|fey wanderer|xphb|3|xphb", 3, { wis: 8 }, CHARISMA_SKILLS(1)],
    ["subclassFeature:elegant courtier|fighter|phb|samurai|xge|7|xge", 7, { wis: 12 }, { persuasion: 1 }],
    ["subclassFeature:elegant courtier|fighter|phb|samurai|xge|7|xge", 7, { wis: 8 }, {}],
    ["classFeature:magician|druid|xphb|1|xphb", 1, { wis: 16 }, { arcana: 3, nature: 3 }],
    ["classFeature:magician|druid|xphb|1|xphb", 1, { wis: 10 }, { arcana: 1, nature: 1 }],
    ["classFeature:thaumaturge|cleric|xphb|1|xphb", 8, { wis: 18 }, { arcana: 4, religion: 4 }],
    ["classFeature:thaumaturge|cleric|xphb|1|xphb", 1, { wis: 8 }, { arcana: 1, religion: 1 }],
    ["feat:observant|phb", 1, {}, { passive: 5 }],
  ])("%s at level %i with %o adds what it prints", (key, level, scores, expected) => {
    expect(added(sheetWith(row(key), level, scores))).toEqual(expected);
  });

  test("Soul of Artifice adds one to every save for each attuned item", () => {
    const key = "classFeature:soul of artifice|artificer|tce|20|tce";
    expect([0, 3, 6].map(attuned => added(sheetWith(row(key), 20, {}, attuned)))).toEqual([{}, SAVES(3), SAVES(6)]);
  });

  test("Enchanting Conversationalist adds Intelligence, at least 1, to the skill its owner picked", () => {
    const key = "subclassFeature:enchanting conversationalist|wizard|xphb|enchanter|au|3|au";
    expect(added(sheetWith(row(key), 3, { int: 17 }, 0, persuasion))).toEqual({ persuasion: 3 });
    expect(added(sheetWith(row(key), 3, { int: 8 }, 0, persuasion))).toEqual({ persuasion: 1 });
    expect(added(sheetWith(row(key), 3, { int: 17 }))).toEqual({});
  });

  // PHB p72: round up. PSA p16: round down. Both only on a check that does not use the proficiency bonus.
  test("Remarkable Athlete and Kefnet's Blessing give their half proficiency to untrained checks", () => {
    const athlete = "subclassFeature:remarkable athlete|fighter|phb|champion|phb|7|phb";
    expect([7, 9, 13, 17].map(level => {
      const { skills, initiative } = sheetWith(row(athlete), level, { dex: 14 });
      return [skills.athletics.proficiency, skills.stealth.proficiency, initiative.proficiency, initiative.total, skills.arcana.proficiency];
    })).toEqual([[2, 2, 2, 4, 0], [2, 2, 2, 4, 0], [3, 3, 3, 5, 0], [3, 3, 3, 5, 0]]);

    const ibis = sheetWith(row("lineage:ibis-headed|aven|psa|psa"), 1, { int: 8 });
    expect(Object.entries(ibis.skills).filter(([, value]) => value.proficiency).map(([skill, value]) => [skill, value.total])).toEqual(
      ["arcana", "history", "investigation", "nature", "religion"].map(skill => [skill, 0]));
    expect(sheetWith(row("lineage:ibis-headed|aven|psa|psa"), 5).skills.arcana.total).toBe(1);
  });

  // TCE p. 76: one-handed, so versatile weapons count and two-handed ones do not.
  test("the 2014 Bladesinger picks among the one-handed melee weapons", () => {
    const { choices } = rows.get("subclassFeature:training in war and song (bladesinging)|wizard|phb|bladesinging|tce|2|tce")!.content;
    expect(choices.flatMap(choice => "values" in choice ? choice.values ?? [] : []).map(value => (value as { label: string }).label)).toEqual([
      "Battleaxe", "Club", "Dagger", "Flail", "Handaxe", "Javelin", "Lance", "Light Hammer", "Longsword", "Mace", "Morningstar", "Quarterstaff",
      "Rapier", "Scimitar", "Shortsword", "Sickle", "Spear", "Trident", "War Pick", "Warhammer", "Whip",
    ]);
  });
});

/** A record's counters and the spells it casts without a slot, one line each. */
function limits({ content: { metadata } }: PcCatalogImportRow): string[] {
  return [
    ...(metadata.resources ?? []).map(({ key, label, capacity, recovery, branch }) => `${label} [${key}]: ${
      capacity.kind === "fixed" ? capacity.amount : capacity.kind === "formula" ? `${capacity.by} x${capacity.factor}` : capacity.kind
    }, ${recovery.map(rule => rule.on).join()}${branch ? `, ${branch.alternativeId}` : ""}`),
    ...(metadata.spellSuggestions ?? []).flatMap(({ name, level, spellGrant }) => {
      const terms = spellGrant?.terms;
      if (terms?.kind !== "limited") return [];
      const { capacity, recovery, per } = terms;
      return `${name}@${level}: ${capacity.kind === "fixed" ? capacity.uses : capacity.kind === "ability" ? capacity.ability : capacity.kind} ${recovery}${
        per === "group" ? ", shared" : ""}${spellGrant!.withSlot ? ", slots" : ""}`;
    }),
  ];
}

const expectValid = (row: PcCatalogImportRow) => expect(validatePcCatalogOption({
  kind: row.kind, name: row.name, description: "Rules.", level: row.level, metadata: row.content.metadata, choices: row.content.choices,
} as never)).toMatchObject({ ok: true });

describe.skipIf(!existsSync(data))("the armor models' weapons and speed, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const EFA = (name: string) => `subclassFeature:${name}|artificer|efa|armorer|efa|3|efa`;
  const TCE = (name: string) => `subclassFeature:${name}|artificer|tce|armorer|tce|3|tce`;

  /** A character of Int 20 with the model's rows, in worn light armor unless `armored` is false. */
  function model(keys: string[], level: number, scores: Partial<Record<PcAbility, number>> = {}, armored = true) {
    const entity: DnD5eEntityDetails = {
      templateId: 1, name: "Tinka", createdAt: "", role: "pc", size: "small", alignment: "", hp: 20, ac: 10, speeds: { walk: 30 },
      abilityScores: { str: 10, dex: 14, con: 10, int: 20, wis: 10, cha: 10, ...scores }, source: "homebrew", imported: false, locallyEdited: false,
    };
    const features: PcFeature[] = keys.map((key, index) => ({
      id: `f${index}` as PcFeature["id"], name: rows.get(key)!.name, category: "subclass", choices: [], paragraphs: [], classId: "c" as PcClass["id"],
      source: pcWithOptionMarks({ name: rows.get(key)!.name, catalogId: index + 1 },
        { id: index + 1, kind: rows.get(key)!.kind, metadata: rows.get(key)!.content.metadata, choices: [] } as unknown as PcCatalogOptionDetail),
    }));
    const items = armored ? [{ rowId: "armor", name: "Leather Armor", quantity: 1, equipped: true, rules: { category: "light armor" } } as PcInventoryRow] : [];
    return calculatePcSheet(entity, {
      ...initialPcBuild(entity), classes: [{ id: "c" as never, origin: { name: "Artificer" }, level, hitDie: 8 }], features,
    }, initialPcPlayState(), items);
  }
  const lines = (sheet: PcCalculatedSheet) => sheet.attacks.filter(({ id }) => id.startsWith("unarmed:")).map(({ name, rollValue, damageValues: [{ expression, type }], range }) =>
    `${name}: +${rollValue}, ${expression} ${type}${range ? `, ${range}` : ""}`);

  // EFA p15-16: [rows, level, line]. Int 20 is +5, the proficiency bonus 2 at level 3, 4 at 9, 5 at 15.
  test.each<[string, string[], number, string]>([
    ["Dreadnaught", [EFA("dreadnaught")], 3, "Force Demolisher: +7, 1d10+5 force"],
    ["Dreadnaught", [EFA("dreadnaught")], 9, "Force Demolisher: +10, 1d10+6 force"],
    ["Dreadnaught", [EFA("dreadnaught")], 15, "Force Demolisher: +11, 2d6+6 force"],
    ["Guardian", [EFA("guardian")], 3, "Thunder Pulse: +7, 1d8+5 thunder"],
    ["Guardian", [EFA("guardian")], 9, "Thunder Pulse: +10, 1d8+6 thunder"],
    ["Guardian", [EFA("guardian")], 15, "Thunder Pulse: +11, 1d10+6 thunder"],
    ["Infiltrator", [EFA("infiltrator")], 3, "Lightning Launcher: +7, 1d6+5 lightning, 90/300 ft."],
    ["Infiltrator", [EFA("infiltrator")], 9, "Lightning Launcher: +10, 1d6+6 lightning, 90/300 ft."],
    ["Infiltrator", [EFA("infiltrator")], 15, "Lightning Launcher: +11, 2d6+6 lightning, 90/300 ft."],
    ["2020 Guardian", [TCE("thunder gauntlets")], 3, "Thunder Gauntlets: +7, 1d8+5 thunder"],
    ["2020 Guardian", [TCE("thunder gauntlets")], 15, "Thunder Gauntlets: +10, 1d8+5 thunder"],
    ["2020 Infiltrator", [TCE("lightning launcher"), TCE("powered steps")], 9, "Lightning Launcher: +9, 1d6+5 lightning, 90/300 ft."],
  ])("%s %#", (_, keys, level, line) => {
    expect(lines(model(keys, level))).toEqual([line]);
  });

  // PHB p72 and XPHB p209: Archery adds 2 to attack rolls with ranged weapons, and the launcher is one. [level, without, with].
  test("Archery adds 2 to the launcher's attack roll and nothing to its damage or to a melee model weapon", () => {
    const ARCHERY = "feat:archery|xphb";
    for (const [keys, level, plain, aimed] of [
      [[EFA("infiltrator")], 8, "+8, 1d6+5", "+10, 1d6+5"], [[EFA("infiltrator")], 9, "+10, 1d6+6", "+12, 1d6+6"],
      [[TCE("lightning launcher")], 8, "+8, 1d6+5", "+10, 1d6+5"], [[TCE("lightning launcher")], 9, "+9, 1d6+5", "+11, 1d6+5"],
    ] as [string[], number, string, string][]) {
      const line = (roll: string) => `Lightning Launcher: ${roll} lightning, 90/300 ft.`;
      expect(lines(model(keys, level))).toEqual([line(plain)]);
      expect(lines(model([...keys, ARCHERY], level))).toEqual([line(aimed)]);
    }
    for (const melee of [EFA("dreadnaught"), EFA("guardian"), TCE("thunder gauntlets")]) {
      expect(lines(model([melee, ARCHERY], 9))).toEqual(lines(model([melee], 9)));
    }
  });

  test("Strength or Dexterity above Intelligence is used instead, on the melee and the ranged weapon", () => {
    expect(lines(model([EFA("guardian")], 3, { str: 20, int: 12 }))).toEqual(["Thunder Pulse: +7, 1d8+5 thunder"]);
    expect(lines(model([EFA("infiltrator")], 3, { dex: 18, int: 12 }))).toEqual(["Lightning Launcher: +6, 1d6+4 lightning, 90/300 ft."]);
  });

  test("Infiltrator armor adds 5 feet of speed, and neither it nor a weapon counts without armor", () => {
    for (const keys of [[EFA("infiltrator")], [TCE("lightning launcher"), TCE("powered steps")]]) {
      expect(model(keys, 3).speeds.walk).toBe(35);
      expect(model(keys, 3, {}, false).speeds.walk).toBe(30);
      expect(lines(model(keys, 3, {}, false))).toEqual([]);
    }
    expect(model([EFA("guardian")], 3).speeds.walk).toBe(30);
  });
});

describe.skipIf(!existsSync(data))("2014 Umbral Sight, from the pinned record", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const row = () => rows.get("subclassFeature:umbral sight|ranger|phb|gloom stalker|xge|3|xge")!;

  // XGE p41: darkvision 60, or 30 more for a race that gives it.
  test("asks which of the two it is, each with its own darkvision", () => {
    expect(row().content.metadata.senseEffects).toMatchObject([
      { sense: "darkvision", mode: "absolute", distance: 60, branch: { groupId: "umbral-sight", alternativeId: "new" } },
      { sense: "darkvision", mode: "add", distance: 30, branch: { groupId: "umbral-sight", alternativeId: "race" } },
    ]);
    expectValid(row());
  });
});

describe.skipIf(!existsSync(data))("counters and free casts, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);

  test.each<[string, string[]]>([
    ["subclassFeature:walker in dreams|druid|phb|dreams|xge|14|xge",
      ["dream@14: 1 long, shared", "scrying@14: 1 long, shared", "teleportation circle@14: 1 long, shared"]],
    ["subclassFeature:misty wanderer|ranger|phb|fey wanderer|tce|15|tce", ["misty step@15: wis long"]],
    ["subclassFeature:misty wanderer|ranger|xphb|fey wanderer|xphb|15|xphb", ["misty step@15: wis long"]],
    ["subclassFeature:dispelling recovery|cleric|xphb|arcana|au|6|au", ["dispel magic@6: 1 short"]],
    ["subclassFeature:ethereal step|ranger|phb|horizon walker|xge|7|xge", ["Ethereal Step [ethereal-step]: 1, short,long"]],
    // The present beast's family decides, and the sheet keeps its one use with the beast.
    ["classFeature:pet specialization|ranger|xphb|6|wow", []],
    ["subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow",
      ["Mystic Brew [mystic-brew]: 1, short,long", "Refreshing Dip Dice [refreshing-dip]: classLevel x0.5, manual"]],
    ["feat:arathi heritage|wow", ["Lethargy Resilience (back after 1d4 Long Rests) [lethargy-resilience]: 1, manual"]],
    ...["cloud", "fire", "frost", "hill", "stone", "storm"].map((giant): [string, string[]] =>
      [`feat:strike of the giants; ${giant}|bgg`, ["Strike of the Giants [strike-of-the-giants]: proficiency x1, long"]]),
  ])("%s has the printed uses", (key, printed) => {
    const row = rows.get(key)!;
    expect(limits(row)).toEqual(printed);
    expectValid(row);
  });
  // EFA pp. 39-45: the extra slot, and the list it shares with the mark feats. Each mark but the Aberrant one prints a
  // table of nine spells.
  test("Potent Dragonmark adds one slot for the spells of the held Dragonmark feat, whose tables are list additions", () => {
    const row = rows.get("feat:potent dragonmark|efa")!;
    expect(limits(row)).toEqual(["Potent Dragonmark slot [dragonmark-slot]: 1, short,long"]);
    expect(row.content.metadata.featSpellSlot).toEqual({ resourceKey: "dragonmark-slot", family: "D" });
    expectValid(row);
    const tables = [...rows.values()].filter(entry => entry.kind === "feat" && entry.source === "EFA" && entry.families?.includes("D"))
      .map(entry => [entry.name, entry.content.metadata.spellSuggestions?.filter(spell => spell.mode === "expanded").length ?? 0]);
    expect(tables).toHaveLength(13);
    expect(tables.filter(([, count]) => count !== 9)).toEqual([["Aberrant Dragonmark", 0]]);
  });
  // FRHoF p. 39, Wish Magic: every level 1 spell of the XPHB Sorcerer list cast with an action, all on the feat's one use.
  test("Genie Magic lists its 18 spells, paid by its one use at the feat's level", () => {
    const row = rows.get("feat:genie magic|frhof")!;
    expect(limits(row)[0]).toBe("Wish Magic [wish-magic]: 1, long");
    expect(row.content.metadata.spellUse).toEqual({ resourceKey: "wish-magic", castLevelAt: [1, 11, 17] });
    expect(row.content.metadata.spellSuggestions!.map(spell => spell.name.toLowerCase())).toEqual([
      "burning hands", "charm person", "chromatic orb", "color spray", "comprehend languages", "detect magic", "disguise self", "false life",
      "fog cloud", "grease", "ice knife", "mage armor", "magic missile", "ray of sickness", "silent image", "sleep", "thunderwave", "witch bolt",
    ]);
    expect([...rows.values()].filter(entry => entry.content.metadata.spellUse).map(entry => entry.key)).toEqual([row.key]);
    expectValid(row);
  });
  // EFA pp. 11, 13 and TCE pp. 9, 14: [level, Intelligence modifier, uses]. Twice the modifier with a minimum of 2,
  // and the elixirs a Long Rest makes.
  test.each<[string, [number, number, number][]]>([
    ["classFeature:spell-storing item|artificer|efa|11|efa", [[11, 5, 10], [11, 4, 8], [11, 0, 2], [11, -1, 2]]],
    ["classFeature:spell-storing item|artificer|tce|11|tce", [[11, 4, 8], [12, 5, 10], [11, -1, 2]]],
    ["subclassFeature:experimental elixir|artificer|efa|alchemist|efa|3|efa", [[3, 5, 2], [4, 5, 2], [5, 5, 3], [9, 5, 4], [15, 5, 5]]],
    ["subclassFeature:experimental elixir|artificer|tce|alchemist|tce|3|tce", [[3, 5, 1], [5, 5, 1], [6, 5, 2], [15, 5, 3]]],
  ])("%s counts its uses by level", (key, printed) => {
    const row = rows.get(key)!;
    const [{ capacity, recovery }] = row.content.metadata.resources!;
    const classId = "c" as PcClass["id"];
    expect(recovery).toEqual([{ on: "long", kind: "all" }]);
    for (const [level, int, uses] of printed) {
      expect([level, int, poolCapacity({ capacity: 0, scaling: capacity.kind === "fixed" ? capacity : { ...capacity, classId } }, {
        classes: [{ id: classId, level } as PcClass], characterLevel: level, proficiency: 2, modifiers: { str: 0, dex: 0, con: 0, int, wis: 0, cha: 0 },
      })]).toEqual([level, int, uses]);
    }
    expectValid(row);
  });
  // EFA pp. 43-44 and AU p. 32: a later feat changes an earlier counter, or a counter follows the raised score.
  test.each<[string, unknown]>([
    ["feat:greater aberrant mark|efa", [{ resourceKey: "aberrant-fortitude", shortRest: true }]],
    ["feat:greater mark of healing|efa", [{ spell: "Cure Wounds", of: { name: "Mark of Healing", book: "EFA" }, uses: "proficiency" }]],
    ["feat:spell subterfuge|au", [{ resourceKey: "spell-subterfuge", uses: { abilityOf: "ability-1" } }]],
  ])("%s changes the counter it names", (key, rules) => {
    const row = rows.get(key)!;
    expect(row.content.metadata.poolRules).toEqual(rules);
    expectValid(row);
  });
});

describe.skipIf(!existsSync(data))("resistances that follow a subclass's spell package, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const answers = (key: string) => rows.get(key)!.content.metadata.defenses?.map(({ value, level, branch }) =>
    `${branch!.alternativeId.replace("spells-named-", "")}: ${value}@${level}`);
  const LAND = ["arid-land: fire@10", "polar-land: cold@10", "temperate-land: lightning@10", "tropical-land: poison@10"];
  const GENIE = ["dao: bludgeoning@6", "djinni: thunder@6", "efreeti: fire@6", "marid: cold@6"];

  // XPHB p. 85 and TCE p. 73, the tables the two features print.
  test.each<[string, string[]]>([
    ["subclass:land|druid|xphb|xphb", LAND], ["subclass:land|druid|wow|wow", LAND],
    ["subclass:genie|warlock|phb|tce", GENIE], ["subclass:genie|warlock|xphb|tce", GENIE],
  ])("%s gives one resistance per answer", (key, printed) => {
    expect(answers(key)).toEqual(printed);
    const row = rows.get(key)!;
    expect(validatePcCatalogOption({
      kind: row.kind, name: row.name, description: "Rules.", level: row.level, metadata: row.content.metadata, choices: row.content.choices,
    } as never)).toMatchObject({ ok: true });
  });
});

// Records whose tool or language field names a category, or disagrees with their text (C14-3).
describe.skipIf(!existsSync(data))("origin tool and language picks, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const picksFrom = (key: string) => (rows.get(key)?.content.choices ?? []).flatMap(choice => choice.kind === "proficiency"
    ? [[choice.label, choice.count, choice.substituteFor, choice.values.map(value => value.value.split(":")[1])] as const] : []);
  const SETS = ["dice-set", "dragonchess-set", "playing-card-set", "three-dragon-ante-set"];

  test.each<[string, string, number, string[]]>([
    ["background:carouser|abh", "Choose 1 gaming set", 1, ["dice-set", "playing-cards"]],
    ["background:far traveler|scag", "Choose 1 musical instrument or gaming set", 1, ["lute", "dice-set"]],
    ["background:inheritor|scag", "Choose 1 musical instrument or gaming set", 1, ["lute", "dice-set"]],
    ["background:knight of the order|scag", "Choose 1 musical instrument or gaming set", 1, ["lute", "dice-set"]],
    ["background:waterdhavian noble|scag", "Choose 1 gaming set or musical instrument", 1, ["lute", "dice-set"]],
    ["background:prismari student|scc", "Choose 1 artisan's tool or musical instrument", 1, ["lute", "smith-s-tools"]],
    ["background:selesnya initiate|ggr", "Choose 1 artisan's tool or musical instrument", 1, ["lute", "smith-s-tools"]],
    ["background:uthgardt tribe member|scag", "Choose 1 musical instrument or artisan's tool", 1, ["lute", "smith-s-tools"]],
    ["background:witchlight hand|wbtw", "Choose tool proficiencies", 1, ["lute", "disguise-kit"]],
    ["background:variant guild artisan (guild merchant)|phb", "Choose 1 artisan's tool, navigator's tools or a language", 1, ["smith-s-tools", "navigator-s-tools", "elvish"]],
  ])("%s asks which tool, never for the category", (key, label, count, offered) => {
    const [, asked, , values] = picksFrom(key).find(([name]) => name === label)!;
    expect(asked).toBe(count);
    expect(values).toEqual(expect.arrayContaining(offered));
    expect(values.filter(value => ["gaming-set", "musical-instrument", "any-artisans-tool"].includes(value))).toEqual([]);
  });

  // AAG p9, p12 and MPMM p16, p17, p32: "selected from the Player's Handbook". SCAG prints more instruments.
  test.each<[string, string, number]>([
    ["species:astral elf|aag", "trance-1", 37], ["species:eladrin|mpmm", "trance-1", 37], ["species:sea elf|mpmm", "trance-1", 37],
    ["species:shadar-kai|mpmm", "trance-1", 37], ["species:githyanki|mpmm", "tool-1-any", 37], ["species:autognome|aag", "tool-1-any", 0],
  ])("%s offers only what the Player's Handbook prints", (key, choiceKey, weapons) => {
    const choice = rows.get(key)!.content.choices.find(entry => entry.key === choiceKey);
    const offered = choice?.kind === "proficiency" ? choice.values.map(value => value.value) : [];
    const tools = offered.filter(value => value.startsWith("tool:"));
    // 17 artisan's tools, 10 instruments, 4 gaming sets, 6 kits or sets of tools and its "Vehicles (land or water)" (PHB p154).
    expect(tools).toHaveLength(39);
    expect(tools).toEqual(expect.arrayContaining(["tool:vehicles-land", "tool:vehicles-water"]));
    expect(tools).toEqual(expect.arrayContaining(["tool:shawm", "tool:viol", "tool:thieves-tools", "tool:three-dragon-ante-set"]));
    expect(["birdpipes", "glaur", "yarting", "zulkoon"].filter(name => offered.includes(`tool:${name}`))).toEqual([]);
    expect(offered.filter(value => value.startsWith("weapon:"))).toHaveLength(weapons);
  });

  // SCAG p153: "two from among one type of gaming set, one type of musical instrument, and thieves' tools".
  // PHB p125: "a different proficiency of the same kind", and PHB p154 lists vehicles (land or water) as tools. The 2024
  // tools table has none, and a pick of one kind of tool offers that kind alone.
  test.each<[string, string, string[]]>([
    ["background:soldier|phb", "tool-vehicles-land-instead", ["vehicles-water"]],
    ["background:criminal|phb", "tool-thieves-tools-instead", ["vehicles-land", "vehicles-water"]],
    ["background:custom background|phb", "skill-tool-language-1", ["vehicles-land", "vehicles-water"]],
    ["feat:skilled|phb", "", ["vehicles-land", "vehicles-water"]],
    ["feat:prodigy|xge", "", ["vehicles-land", "vehicles-water"]],
    ["species:warforged|erlw", "", ["vehicles-land", "vehicles-water"]],
    ["feat:skilled|xphb", "", []],
    ["species:warforged|efa", "", []],
    ["background:entertainer|phb", "tool-1-anyMusicalInstrument", []],
  ])("%s offers the vehicles its printed tools include", (key, choiceKey, vehicles) => {
    const offered = rows.get(key)!.content.choices.flatMap(choice => choice.kind === "proficiency" && (!choiceKey || choice.key === choiceKey)
      ? choice.values.filter(value => value.category === "tool") : []);
    expect(offered.length).toBeGreaterThan(4);
    expect(offered.flatMap(({ value, label }) => value.startsWith("tool:vehicles") ? [[value, label]] : []))
      .toEqual(vehicles.map(name => [`tool:${name}`, name === "vehicles-land" ? "Vehicles (Land)" : "Vehicles (Water)"]));
  });

  test("Urban Bounty Hunter takes two of the three kinds, never two of one", () => {
    const { metadata, choices } = rows.get("background:urban bounty hunter|scag")!.content;
    const takes = metadata.groups!.flatMap(group => group.alternatives.map(({ id }) => [
      ...(metadata.proficiencies ?? []).filter(entry => entry.kind === "tool" && entry.branch?.alternativeId === id).map(entry => entry.value),
      ...choices.flatMap(choice => choice.kind === "proficiency" && !choice.substituteFor && choice.branch?.alternativeId === id
        ? [`${choice.count} of ${choice.values.some(value => value.value === "tool:lute") ? "instruments" : "gaming sets"}`] : []),
    ]));
    expect(takes).toEqual([["1 of gaming sets", "1 of instruments"], ["thieves' tools", "1 of gaming sets"], ["thieves' tools", "1 of instruments"]]);
  });

  test("a gaming set pick offers the four printed sets", () => {
    expect(picksFrom("background:augen trust (spy)|egw").flatMap(([, , instead, values]) => instead ? [] : values)).toEqual(SETS);
  });

  test("Clan Crafter speaks Dwarvish, and asks another only of a character who already does", () => {
    const row = rows.get("background:clan crafter|scag")!;
    expect(row.content.metadata.proficiencies!.filter(entry => entry.kind === "language")).toEqual([{ kind: "language", value: "dwarvish", label: "Dwarvish", grantId: "clan-crafter-dwarvish" }]);
    expect(picksFrom(row.key).filter(([, , instead]) => instead).map(([, count, instead]) => [count, instead])).toEqual([[1, "clan-crafter-dwarvish"], [1, "skill-history"], [1, "skill-insight"]]);
    expect(picksFrom(row.key).filter(([label]) => label === "Choose language proficiencies")).toEqual([]);
  });

  test("Quicksmithing gives quicksmith's tools and asks nothing about tools", () => {
    expect(rows.get("feat:quicksmithing|psk")!.content.metadata.proficiencies).toEqual([{ kind: "tool", value: "quicksmith's tools", label: "Quicksmith's Tools" }]);
    expect(picksFrom("feat:quicksmithing|psk")).toEqual([]);
  });
});

describe.skipIf(!existsSync(data))("Tool Expertise, from the pinned records", () => {
  test("the Artificer's doubles every tool check", () => {
    const row = pinnedRows().find(entry => entry.key === "classFeature:tool expertise|artificer|tce|6|tce");
    expect(row?.content.metadata.toolExpertise).toBe(true);
  });
});

// LFL, WoW p76, XPHB p189 (the lineage cantrips) and TCE pp. 52 and 57 (Blessed and Druidic Warrior).
describe.skipIf(!existsSync(data))("printed cantrip defaults and exchange lines, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);
  const cantrips = (key: string) => rows.get(key)!.content.choices.flatMap(choice => choice.kind === "spell" && choice.filter.levels?.join() === "0"
    ? [[choice.startsAs, choice.allowances?.map(line => line.text)] as const] : []);

  test.each<[string, string, string]>([
    ["lineage:elf; lorwyn lineage|elf|lfl|lfl", "Thorn Whip", "Druid"],
    ["lineage:elf; blood elf lineage|elf|wow|wow", "Prestidigitation", "Wizard"],
    ["lineage:elf; high elf lineage|elf|wow|wow", "Prestidigitation", "Wizard"],
    ["lineage:elf; high elf lineage|elf|xphb|xphb", "Prestidigitation", "Wizard"],
  ])("%s starts on its cantrip and says it can be exchanged", (key, name, list) => {
    expect(cantrips(key)).toEqual([[{ name, source: "XPHB" }, [`Whenever you finish a Long Rest, you can replace this cantrip with another ${list} cantrip.`]]]);
  });

  test.each([["blessed", "Paladin", "Cleric"], ["druidic", "Ranger", "Druid"]])("%s Warrior says a cantrip can be replaced on a level, and starts on none", (name, holder, list) => {
    expect(cantrips(`optionalFeature:${name} warrior|tce`)).toEqual([[undefined, [`When you gain a ${holder} level, you can replace one of these cantrips with another ${list} cantrip.`]]]);
  });

  test.each<[string, number[], string[], string[], string[], string]>([
    [
      "subclass:aberrant mind|sorcerer|phb|tce",
      [1, 1, 3, 3, 5, 5, 7, 7, 9, 9],
      ["divination", "enchantment"],
      ["mind sliver"],
      ["Arms of Hadar", "Dissonant Whispers", "Calm Emotions", "Detect Thoughts", "Hunger of Hadar", "Sending", "Evard's Black Tentacles", "Summon Aberration", "Rary's Telepathic Bond", "Telekinesis"],
      "When you gain a Sorcerer level, you can replace one Psionic Spells spell with another Divination or Enchantment spell of its level from the Sorcerer, Warlock or Wizard list.",
    ],
    [
      "subclass:aberrant mind|sorcerer|xphb|tce",
      [3, 3, 3, 3, 5, 5, 7, 7, 9, 9],
      ["divination", "enchantment"],
      ["mind sliver"],
      ["Arms of Hadar", "Dissonant Whispers", "Calm Emotions", "Detect Thoughts", "Hunger of Hadar", "Sending", "Evard's Black Tentacles", "Summon Aberration", "Rary's Telepathic Bond", "Telekinesis"],
      "When you gain a Sorcerer level, you can replace one Psionic Spells spell with another Divination or Enchantment spell of its level from the Sorcerer, Warlock or Wizard list.",
    ],
    [
      "subclass:clockwork soul|sorcerer|phb|tce",
      [1, 1, 3, 3, 5, 5, 7, 7, 9, 9],
      ["abjuration", "transmutation"],
      [],
      ["Alarm", "Protection from Evil and Good", "Aid", "Lesser Restoration", "Dispel Magic", "Protection from Energy", "Freedom of Movement", "Summon Construct", "Greater Restoration", "Wall of Force"],
      "When you gain a Sorcerer level, you can replace one Clockwork Magic spell with another Abjuration or Transmutation spell of its level from the Sorcerer, Warlock or Wizard list.",
    ],
    [
      "subclass:clockwork soul|sorcerer|xphb|tce",
      [3, 3, 3, 3, 5, 5, 7, 7, 9, 9],
      ["abjuration", "transmutation"],
      [],
      ["Alarm", "Protection from Evil and Good", "Aid", "Lesser Restoration", "Dispel Magic", "Protection from Energy", "Freedom of Movement", "Summon Construct", "Greater Restoration", "Wall of Force"],
      "When you gain a Sorcerer level, you can replace one Clockwork Magic spell with another Abjuration or Transmutation spell of its level from the Sorcerer, Warlock or Wizard list.",
    ],
  ])("%s turns its levelled spells into exchangeable choices starting on the printed spells", (key, unlockLevels, schools, fixed, starts, reminder) => {
    const row = rows.get(key)!;
    expect((row.content.metadata.spellSuggestions ?? []).map(spell => spell.name.toLowerCase())).toEqual(fixed);
    const spellChoices = row.content.choices.filter(choice => choice.kind === "spell");
    expect(spellChoices).toHaveLength(10);
    expect(spellChoices.map(choice => choice.level)).toEqual(unlockLevels);
    expect(spellChoices.map(choice => choice.filter.levels)).toEqual([[1], [1], [2], [2], [3], [3], [4], [4], [5], [5]]);
    expect(spellChoices.map(choice => choice.startsAs?.name)).toEqual(starts);
    for (const choice of spellChoices) {
      expect(choice).toMatchObject({
        count: 1, mode: "known", spellGrant: { groupId: "spells-1", levelBasis: "classLevel" },
        filter: { classes: ["Sorcerer", "Warlock", "Wizard"], schools },
        allowances: [{ text: reminder }],
      });
    }
  });

  test("the 2024 Aberrant and Clockwork Sorcerer subclasses keep fixed spell grants and no spell choices", () => {
    for (const key of ["subclass:aberrant|sorcerer|xphb|xphb", "subclass:clockwork|sorcerer|xphb|xphb"]) {
      const row = rows.get(key)!;
      expect(row.content.choices.filter(choice => choice.kind === "spell")).toEqual([]);
      expect((row.content.metadata.spellSuggestions ?? []).length).toBeGreaterThanOrEqual(10);
    }
  });

  test("TCE Psionic Sorcery carries the dynamic payment mark and no fixed duplicate spells", () => {
    const row = rows.get("subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce")!;
    expect(row.content.metadata.psionicSorcery).toBe(true);
    expect(row.content.metadata.spellSuggestions).toBeUndefined();
  });
});

describe.skipIf(!existsSync(data))("Draconic, improvised weapons and mastery kinds, from the pinned records", () => {
  const rows = new Map(existsSync(data) ? pinnedRows().map(row => [row.key, row]) : []);

  // FRHoF p37, PHB p170.
  test("Cult of the Dragon Initiate gives Draconic and asks a language only of who knows it; Tavern Brawler names improvised weapons", () => {
    const cult = rows.get("feat:cult of the dragon initiate|frhof")!.content;
    expect(cult.metadata.proficiencies?.filter(entry => entry.kind === "language")).toEqual([{ kind: "language", value: "draconic", label: "Draconic", grantId: "cult-draconic" }]);
    expect(cult.choices.filter(choice => choice.kind === "proficiency").map(choice => choice.kind === "proficiency" && [choice.count, choice.substituteFor])).toEqual([[1, "cult-draconic"]]);
    expect(rows.get("feat:tavern brawler|phb")!.content.metadata.proficiencies).toContainEqual({ kind: "weapon", value: "improvised weapons", label: "Improvised Weapons" });
  });

  test("every mastery kind says whether it is simple or martial", () => {
    const [choice] = rows.get("feat:weapon master|xphb")!.content.choices.filter(entry => entry.kind === "proficiency");
    const category = Object.fromEntries(choice.kind === "proficiency" ? choice.values.map(value => [value.label, value.weaponCategory]) : []);
    expect([category.Club, category.Battleaxe]).toEqual(["simple", "martial"]);
  });
});

// SRD 5.2.1 p92: a shield's Armor Class needs training. The mark says which class records give none.
describe.skipIf(!existsSync(data))("classes that give no shield training, from the pinned records", () => {
  test("Sorcerer, Monk, Wizard, Bard, Rogue and Warlock are marked; a class with shields is not", () => {
    const marked = new Map(pinnedRows().filter(row => row.kind === "class").map(row => [`${row.name}|${row.source}`,
      pcWithOptionMarks<PcOrigin>({ name: row.name }, { id: 1, kind: row.kind, metadata: row.content.metadata, choices: row.content.choices } as PcCatalogOptionDetail)
        .applied?.includes("effect.shieldTraining=none") ?? false]));
    for (const name of ["Sorcerer", "Monk", "Wizard", "Bard", "Rogue", "Warlock"]) expect([name, marked.get(`${name}|XPHB`)]).toEqual([name, true]);
    for (const name of ["Barbarian", "Cleric", "Druid", "Fighter", "Paladin", "Ranger"]) expect([name, marked.get(`${name}|XPHB`)]).toEqual([name, false]);
    expect(marked.get("Artificer|EFA")).toBe(false);
  });
});
