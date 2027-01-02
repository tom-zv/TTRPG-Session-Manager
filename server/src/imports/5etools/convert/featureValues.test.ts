import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogFeatureValue } from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { isPcFeatureValue } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { FEATURE_VALUE_KEYS } from "./featureValues.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The reviewed values of featureValues.ts against the pinned 5etools records, so a key that matches no record, or a value
// that is not the printed one, fails. It needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is
// skipped without it. Expected values are read from each record's printed text.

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

/** A value in one short form: `Healing elixir 2d8@3 3d8@9 +int`, `Breath Weapon DC con`, `DC cha from 3`. */
function written(value: PcCatalogFeatureValue): string {
  const label = value.label ? `${value.label} ` : "";
  if (value.kind === "number") return `${label}${value.steps.map(step => `${step.value}@${step.level}`).join(" ")}`;
  if (value.kind !== "dice") {
    return `${label}${value.kind === "dc" ? value.spell ? "spell DC" : "DC" : "Attack"} ${value.abilities.join("/")}${value.answeredBy ? ` of ${value.answeredBy}` : ""}${value.from ? ` from ${value.from}` : ""}`;
  }
  const steps = value.steps.map(step => `${value.count ? `(${value.count})` : step.count}d${value.facesFrom ?? step.faces}@${step.level}`).join(" ");
  return `${value.upgrade ? "^" : ""}${label}${steps}${value.plus ? ` +${value.plus}` : ""}`;
}

/** A class-level die table by the levels it changes at. */
const dieSteps = (row: PcCatalogImportRow) => (row.content.metadata.featureDice ?? []).map(({ count, faces }, index, table) =>
  index === 0 || count !== table[index - 1].count || faces !== table[index - 1].faces ? `${count}d${faces}@${index + 1}` : undefined)
  .filter(Boolean).join(" ");

const WIS_STARS = ["1d8@3 2d8@10 +wis"];
const BREATH = ["Breath Weapon 1d10@1 2d10@5 3d10@11 4d10@17", "Breath Weapon DC con"];
const BREATH_2014 = ["Breath Weapon 2d6@1 3d6@6 4d6@11 5d6@16", "Breath Weapon DC con"];
const HEALING_HANDS = "Healing Hands (proficiency)d4@1";
const AASIMAR = [HEALING_HANDS, "Necrotic Shroud DC cha from 3"];
const HORNS = ["Hammering Horns DC str"];
const STONE = ["Stone's Endurance 1d12@1 +con"];
const ONE_MANEUVER = ["Superiority die 1d6@1", "Maneuver DC str/dex"];

/** Record → the values it prints. */
const PRINTED: Readonly<Record<string, string[]>> = {
  "subclassFeature:unbreakable majesty|bard|phb|glamour|xge|14|xge": ["spell DC cha"],
  "subclassFeature:unbreakable majesty|bard|xphb|glamour|xphb|14|xphb": ["spell DC cha"],
  "subclassFeature:experimental elixir|artificer|efa|alchemist|efa|3|efa": ["Healing elixir 2d8@3 3d8@9 4d8@15 +int"],
  "subclassFeature:experimental elixir|artificer|tce|alchemist|tce|3|tce": ["Healing elixir 2d4@3 +int"],
  "subclassFeature:reanimator's skill set|artificer|efa|reanimator|rhw|3|rhw": ["Jolt to Life 2d4@3 3d4@11 4d4@17", "spell DC int"],
  "subclassFeature:eldritch cannon|artificer|efa|artillerist|efa|3|efa": ["Protector 1d8@3 2d8@9 +int", "spell DC int", "Attack int"],
  "subclassFeature:eldritch cannon|artificer|tce|artillerist|tce|3|tce": ["Protector 1d8@3 +int", "spell DC int", "Attack int"],
  "subclassFeature:explosive cannon|artificer|efa|artillerist|efa|9|efa": ["spell DC int", "Attack int"],
  "subclassFeature:explosive cannon|artificer|tce|artillerist|tce|9|tce": ["spell DC int", "Attack int"],
  "subclassFeature:intimidating presence|barbarian|xphb|berserker|xphb|14|xphb": ["DC str"],
  "subclassFeature:intimidating presence|barbarian|phb|berserker|phb|10|phb": ["DC cha"],
  "subclassFeature:vitality of the tree|barbarian|xphb|world tree|xphb|3|xphb": ["Life-Giving Force 2d6@3 3d6@9 4d6@16"],
  "subclassFeature:storm aura|barbarian|phb|storm herald|xge|3|xge": ["DC con"],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|3|xge": ["1d6@3 2d6@10 3d6@15 4d6@20", "DC con"],
  "subclassFeature:desert|barbarian|phb|storm herald|xge|3|xge": ["Fire damage 2@3 3@5 4@10 5@15 6@20"],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|3|xge": ["Temporary Hit Points 2@3 3@5 4@10 5@15 6@20"],
  "subclassFeature:desert|barbarian|phb|storm herald|xge|14|xge": ["DC con"],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|14|xge": ["DC con"],
  "subclassFeature:fighting spirit|fighter|phb|samurai|xge|3|xge": ["Temporary Hit Points 5@3 10@10 15@15"],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|14|xge": ["DC con"],
  "subclassFeature:infectious fury|barbarian|phb|beast|tce|10|tce": ["DC con"],
  "subclassFeature:wild surge|barbarian|phb|wild magic|tce|3|tce": ["DC con"],
  "subclassFeature:mighty impel|barbarian|phb|giant|bgg|10|bgg": ["DC str"],
  "subclassFeature:branches of the tree|barbarian|xphb|world tree|xphb|6|xphb": ["DC str"],
  "subclassFeature:raging elements|barbarian|xphb|elements|wow|3|wow": ["Raging Elements DC con", "Icefury Attack con"],
  "subclassFeature:enthralling performance|bard|phb|glamour|xge|3|xge": ["spell DC cha"],
  "subclassFeature:spirits from beyond|bard|xphb|spirits|rhw|3|rhw": ["spell DC cha"],
  "subclassFeature:mote of potential|bard|phb|creation|tce|3|tce": ["spell DC cha"],
  "subclassFeature:words of terror|bard|phb|whispers|xge|3|xge": ["spell DC cha"],
  "subclassFeature:shadow lore|bard|phb|whispers|xge|14|xge": ["spell DC cha"],
  "subclassFeature:tales from beyond|bard|phb|spirits|vrgr|3|vrgr": ["spell DC cha", "Attack cha"],
  "subclassFeature:mantle of inspiration|bard|phb|glamour|xge|3|xge": ["Temporary HP 5@3 8@5 11@10 14@15"],
  "subclassFeature:channel divinity: radiance of the dawn|cleric|phb|light|phb|2|phb": ["spell DC wis"],
  "subclassFeature:channel divinity: radiance of the dawn|cleric|xphb|light|phb|3|phb": ["spell DC wis"],
  "subclassFeature:radiance of the dawn|cleric|xphb|light|xphb|3|xphb": ["spell DC wis"],
  "subclassFeature:channel divinity: charm animals and plants|cleric|phb|nature|phb|2|phb": ["spell DC wis"],
  "subclassFeature:channel divinity: charm animals and plants|cleric|xphb|nature|phb|3|phb": ["spell DC wis"],
  "subclassFeature:channel divinity: order's demand|cleric|phb|order|tce|2|tce": ["spell DC wis"],
  "subclassFeature:channel divinity: order's demand|cleric|xphb|order|tce|3|tce": ["spell DC wis"],
  "subclassFeature:channel divinity: arcane abjuration|cleric|phb|arcana|scag|2|scag": ["spell DC wis"],
  "subclassFeature:channel divinity: arcane abjuration|cleric|xphb|arcana|scag|3|scag": ["spell DC wis"],
  "subclassFeature:channel divinity: read thoughts|cleric|phb|knowledge|phb|6|phb": ["spell DC wis"],
  "subclassFeature:wrath of the storm|cleric|phb|tempest|phb|1|phb": ["spell DC wis"],
  "subclassFeature:holy bolt|cleric|xphb|discipline|wow|3|wow": ["Attack wis"],
  "classFeature:divine spark|cleric|xphb|2|xphb": ["1d8@2 2d8@7 3d8@13 4d8@18 +wis", "spell DC wis"],
  "classFeature:turn undead|cleric|xphb|2|xphb": ["spell DC wis"],
  "subclassFeature:beguiling magic|bard|xphb|glamour|xphb|3|xphb": ["spell DC cha"],
  "subclassFeature:beguiling twist|ranger|xphb|fey wanderer|xphb|7|xphb": ["spell DC wis"],
  "subclassFeature:beguiling twist|ranger|phb|fey wanderer|tce|7|tce": ["spell DC wis"],
  "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd": ["spell DC wis"],
  "subclassFeature:magic-user's nemesis|ranger|phb|monster slayer|xge|11|xge": ["spell DC wis"],
  "subclassFeature:gathered swarm|ranger|phb|swarmkeeper|tce|3|tce": ["spell DC wis"],
  "subclassFeature:mighty swarm|ranger|phb|swarmkeeper|tce|11|tce": ["spell DC wis"],
  "subclassFeature:chilling retribution|ranger|xphb|winter walker|frhof|11|frhof": ["spell DC wis"],
  "subclassFeature:wrath of the wild|ranger|xphb|hollow warden|rhw|3|rhw": ["spell DC wis"],
  "subclassFeature:rot and violence|ranger|xphb|hollow warden|rhw|11|rhw": ["spell DC wis"],
  "subclassFeature:stalker's flurry|ranger|xphb|gloom stalker|xphb|11|xphb": ["spell DC wis"],
  "subclassFeature:draconic presence|sorcerer|phb|draconic|phb|18|phb": ["spell DC cha"],
  "subclassFeature:warping implosion|sorcerer|xphb|aberrant|xphb|18|xphb": ["spell DC cha"],
  "subclassFeature:warping implosion|sorcerer|phb|aberrant mind|tce|18|tce": ["spell DC cha"],
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": ["spell DC cha"],
  "subclassFeature:storm's fury|sorcerer|phb|storm|xge|14|xge": ["spell DC cha"],
  "subclassFeature:fey presence|warlock|phb|archfey|phb|1|phb": ["spell DC cha"],
  "subclassFeature:beguiling defenses|warlock|phb|archfey|phb|10|phb": ["spell DC cha"],
  "subclassFeature:dark delirium|warlock|phb|archfey|phb|14|phb": ["spell DC cha"],
  "subclassFeature:form of dread|warlock|phb|undead|vrgr|1|vrgr": ["spell DC cha"],
  "subclassFeature:form of dread|warlock|xphb|undead|rhw|3|rhw": ["spell DC cha"],
  "subclassFeature:necrotic husk|warlock|xphb|undead|rhw|10|rhw": ["spell DC cha"],
  "optionalFeature:curse of corruption|wow": ["spell DC cha"],
  "subclassFeature:tentacle of the deeps|warlock|phb|fathomless|tce|1|tce": ["1d8@1 2d8@10", "Attack cha"],
  "subclassFeature:steps of the fey|warlock|xphb|archfey|xphb|3|xphb": ["spell DC cha"],
  "subclassFeature:misty escape|warlock|xphb|archfey|xphb|6|xphb": ["spell DC cha"],
  "subclassFeature:hurl through hell|warlock|xphb|fiend|xphb|14|xphb": ["spell DC cha"],
  "subclassFeature:clairvoyant combatant|warlock|xphb|great old one|xphb|6|xphb": ["spell DC cha"],
  "classFeature:channel divinity: turn undead|cleric|phb|2|phb": ["spell DC wis"],
  "classFeature:death coil|death knight|wow|1|wow": ["(cha)d8@1", "spell DC cha"],
  "subclassFeature:soul cleave|demon hunter|wow|demon hunter|wow|3|wow": ["1d12@3 2d12@15 +wis", "spell DC wis"],
  "classFeature:sear undead|cleric|xphb|5|xphb": ["(wis)d8@5"],
  "subclassFeature:wrath of the sea|druid|xphb|sea|xphb|3|xphb": ["(wis)d6@3", "spell DC wis"],
  "subclassFeature:archer|druid|xphb|stars|xphb|3|xphb": [...WIS_STARS, "Attack wis"],
  "subclassFeature:chalice|druid|xphb|stars|xphb|3|xphb": WIS_STARS,
  "subclassFeature:archer|druid|phb|stars|tce|2|tce": ["1d8@2 2d8@10 +wis", "Attack wis"],
  "subclassFeature:chalice|druid|phb|stars|tce|2|tce": ["1d8@2 2d8@10 +wis"],
  "classFeature:second wind|fighter|xphb|1|xphb": ["1d10@1 +classLevel"],
  "classFeature:second wind|fighter|phb|1|phb": ["1d10@1 +classLevel"],
  "classFeature:second wind|warrior sidekick|tce|2|tce": ["1d10@2 +classLevel"],
  "subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb": ["Maneuver DC str/dex"],
  "subclassFeature:combat superiority|fighter|phb|battle master|phb|3|phb": ["Maneuver DC str/dex"],
  "subclassFeature:psionic strike|fighter|xphb|psi warrior|xphb|3|xphb": ["1d6@3 1d8@5 1d10@11 1d12@17 +int"],
  "subclassFeature:psionic strike|fighter|phb|psi warrior|tce|3|tce": ["1d6@3 1d8@5 1d10@11 1d12@17 +int"],
  "subclassFeature:group recovery|fighter|xphb|banneret|frhof|3|frhof": ["1d4@3 +classLevel"],
  "subclassFeature:reclaim potential|fighter|phb|echo knight|egw|15|egw": ["2d6@15 +con"],
  "optionalFeature:trip attack|xphb": ["DC str/dex"],
  "optionalFeature:trip attack|phb": ["DC str/dex"],
  "optionalFeature:menacing attack|xphb": ["DC str/dex"],
  "optionalFeature:menacing attack|phb": ["DC str/dex"],
  "optionalFeature:goading attack|xphb": ["DC str/dex"],
  "optionalFeature:goading attack|phb": ["DC str/dex"],
  "optionalFeature:heroic leap|wow": ["1d8@3 1d10@10 1d12@18", "DC str/dex"],
  "optionalFeature:sweeping attack|xphb": ["1d8@3 1d10@10 1d12@18"],
  "optionalFeature:sweeping attack|phb": ["1d8@3 1d10@10 1d12@18"],
  "optionalFeature:unbroken air|phb": ["DC wis"],
  "optionalFeature:water whip|phb": ["DC wis"],
  "optionalFeature:rally|xphb": ["1d8@3 1d10@10 1d12@18"],
  "optionalFeature:rally|phb": ["1d8@3 1d10@10 1d12@18 +cha"],
  "optionalFeature:fire rune|tce": ["DC con"],
  "optionalFeature:stone rune|tce": ["DC con"],
  "optionalFeature:banishing arrow|xge": ["DC int"],
  "optionalFeature:bursting arrow|xge": ["2d6@3 4d6@18"],
  "optionalFeature:beguiling arrow|xge": ["2d6@3 4d6@18", "DC int"],
  "optionalFeature:enfeebling arrow|xge": ["2d6@3 4d6@18", "DC int"],
  "optionalFeature:grasping arrow|xge": ["2d6@3 4d6@18", "DC int"],
  "optionalFeature:shadow arrow|xge": ["2d6@3 4d6@18", "DC int"],
  "optionalFeature:banishing shot|au": ["1d6@3 1d8@10 1d10@15 1d12@18", "DC int"],
  "optionalFeature:beguiling shot|au": ["2d6@3 2d8@10 2d10@15 2d12@18", "DC int"],
  "optionalFeature:bursting shot|au": ["2d6@3 2d8@10 2d10@15 2d12@18"],
  "optionalFeature:enfeebling shot|au": ["2d6@3 2d8@10 2d10@15 2d12@18", "DC int"],
  "optionalFeature:grasping shot|au": ["1d6@3 1d8@10 1d10@15 1d12@18", "DC int"],
  "optionalFeature:shadow shot|au": ["1d6@3 1d8@10 1d10@15 1d12@18", "DC int"],
  "subclassFeature:telekinetic thrust|fighter|xphb|psi warrior|xphb|7|xphb": ["DC int"],
  "subclassFeature:telekinetic thrust|fighter|phb|psi warrior|tce|7|tce": ["DC int"],
  "subclassFeature:rune carver|fighter|phb|rune knight|tce|3|tce": ["DC con"],
  "subclassFeature:ferocious charger|fighter|phb|cavalier|xge|15|xge": ["DC str"],
  "subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au": ["Arcane Shot DC int"],
  "subclassFeature:arcane shot|fighter|phb|arcane archer|xge|3|xge": ["DC int"],
  "classFeature:psionics|mystic|uathemysticclass|1|uathemysticclass": ["Discipline DC int", "Discipline Attack int", "Psi limit 2@1 3@3 5@5 6@7 7@9"],
  "species:aasimar|xphb": AASIMAR,
  // MPMM p. 7: one revelation is chosen, and only Necrotic Shroud prints a save.
  "species:aasimar|mpmm": [HEALING_HANDS],
  "lineage:aasimar; necrotic shroud|aasimar|mpmm|mpmm": AASIMAR,
  "subclassFeature:breath of the dragon|monk|phb|ascendant dragon|ftd|3|ftd": ["2dmartialArts@3 3dmartialArts@11", "DC wis"],
  "species:dragonborn|xphb": BREATH,
  "species:dragonborn (chromatic)|ftd": BREATH,
  "species:dragonborn (gem)|ftd": BREATH,
  "species:dragonborn (metallic)|ftd": BREATH,
  "species:dragonborn|phb": BREATH_2014,
  "species:earthen|wow": ["Azerite Surge 1d10@1 2d10@5 3d10@11 4d10@17", "Azerite Surge DC con"],
  "species:forsaken|wow": ["Touch of the Grave (proficiency)d4@1"],
  "species:hadozee|aag": ["Hadozee Dodge 1d6@1 +proficiency"],
  "species:goliath|mpmm": STONE,
  "species:goliath|vgm": STONE,
  "species:kenku|mpmm": ["Mimicry DC cha"],
  "species:leonin|mot": ["Daunting Roar DC con"],
  "species:lupin|rhw": ["Howl DC con"],
  "species:minotaur|mpmm": HORNS,
  "species:minotaur|ggr": HORNS,
  "species:minotaur|mot": HORNS,
  "species:naga|psa": ["Bite DC con", "Constrict DC str"],
  "lineage:eladrin|elf|phb|mtf": ["Fey Step DC cha from 3"],
  "feat:agent of order|sato": ["DC int/wis/cha of Scion of the Outer Planes"],
  "feat:boon of energy resistance|xphb": ["Energy Redirection 2d12@1 +con", "Energy Redirection DC con"],
  "feat:dragon fear|xge": ["DC cha"],
  "classFeature:monk's focus|monk|xphb|2|xphb": ["DC wis"],
  "classFeature:quickened healing|monk|phb|4|tce": ["1dmartialArts@4 +proficiency"],
  "classFeature:deflect attacks|monk|xphb|3|xphb": ["Redirect 2dmartialArts@3 +dex", "DC wis"],
  "classFeature:stunning strike|monk|phb|5|phb": ["DC wis"],
  "classFeature:stunning strike|monk|xphb|5|xphb": ["DC wis"],
  "subclassFeature:aspect of the wyrm|monk|phb|ascendant dragon|ftd|11|ftd": ["DC wis"],
  "subclassFeature:open hand technique|monk|phb|open hand|phb|3|phb": ["DC wis"],
  "subclassFeature:quivering palm|monk|phb|open hand|phb|17|phb": ["DC wis"],
  "subclassFeature:hour of reaping|monk|phb|long death|scag|6|scag": ["DC wis"],
  "subclassFeature:touch of the long death|monk|phb|long death|scag|17|scag": ["DC wis"],
  "subclassFeature:land's aid|druid|xphb|land|xphb|3|xphb": ["spell DC wis"],
  "subclassFeature:stormborn|druid|xphb|sea|xphb|10|xphb": ["(wis)d6@10", "spell DC wis"],
  "subclassFeature:oceanic gift|druid|xphb|sea|xphb|14|xphb": ["(wis)d6@14", "spell DC wis"],
  "subclassFeature:twinkling constellations|druid|xphb|stars|xphb|10|xphb": ["Archer and Chalice 2d8@10 +wis", "Archer Attack wis"],
  "subclassFeature:twinkling constellations|druid|phb|stars|tce|10|tce": ["Archer and Chalice 2d8@10 +wis", "Archer Attack wis"],
  "subclassFeature:full of stars|druid|xphb|stars|xphb|14|xphb": ["Archer and Chalice 2d8@10 +wis", "Archer Attack wis"],
  "subclassFeature:full of stars|druid|phb|stars|tce|14|tce": ["Archer and Chalice 2d8@10 +wis", "Archer Attack wis"],
  "subclassFeature:halo of spores|druid|phb|spores|tce|2|tce": ["spell DC wis"],
  "subclassFeature:spreading spores|druid|phb|spores|tce|10|tce": ["spell DC wis"],
  "subclassFeature:summon wildfire spirit|druid|phb|wildfire|tce|2|tce": ["spell DC wis"],
  "subclassFeature:cauterizing flames|druid|phb|wildfire|tce|10|tce": ["2d10@10 +wis"],
  "subclassFeature:hypnotic presence|wizard|xphb|enchanter|au|3|au": ["spell DC int"],
  "subclassFeature:hypnotic gaze|wizard|phb|enchantment|phb|2|phb": ["spell DC int"],
  "subclassFeature:command undead|wizard|phb|necromancy|phb|14|phb": ["spell DC int"],
  "subclassFeature:momentary stasis|wizard|phb|chronurgy|egw|6|egw": ["spell DC int"],
  "subclassFeature:arms of the astral self|monk|phb|astral self|tce|3|tce": ["2dmartialArts@3", "DC wis"],
  "subclassFeature:hand of harm|monk|phb|mercy|tce|3|tce": ["1dmartialArts@3 +wis"],
  "subclassFeature:hand of healing|monk|phb|mercy|tce|3|tce": ["1dmartialArts@3 +wis"],
  "subclassFeature:hand of ultimate mercy|monk|phb|mercy|tce|17|tce": ["4d10@17 +wis"],
  "subclassFeature:one with the blade|monk|phb|kensei|xge|6|xge": ["Deft Strike 1dmartialArts@6"],
  "subclassFeature:radiant sun bolt|monk|phb|sun soul|xge|3|xge": ["1dmartialArts@3 +dex"],
  "subclassFeature:searing arc strike|monk|phb|sun soul|xge|6|xge": ["DC wis"],
  "subclassFeature:searing sunburst|monk|phb|sun soul|xge|11|xge": ["DC wis"],
  "subclassFeature:elemental attunement|monk|xphb|elements|xphb|3|xphb": ["DC wis"],
  "subclassFeature:elemental burst|monk|xphb|elements|xphb|6|xphb": ["3dmartialArts@6", "DC wis"],
  "subclassFeature:hand of harm|monk|xphb|mercy|xphb|3|xphb": ["1dmartialArts@3 +wis"],
  "subclassFeature:hand of healing|monk|xphb|mercy|xphb|3|xphb": ["1dmartialArts@3 +wis"],
  "subclassFeature:hand of ultimate mercy|monk|xphb|mercy|xphb|17|xphb": ["4d10@17 +wis"],
  "subclassFeature:open hand technique|monk|xphb|open hand|xphb|3|xphb": ["DC wis"],
  "subclassFeature:wholeness of body|monk|xphb|open hand|xphb|6|xphb": ["1dmartialArts@6 +wis"],
  "subclassFeature:quivering palm|monk|xphb|open hand|xphb|17|xphb": ["DC wis"],
  "classFeature:ki|monk|phb|2|phb": ["DC wis"],
  "subclassFeature:tranquility|monk|phb|open hand|phb|11|phb": ["DC wis"],
  "subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow": ["Cinnamon Dragon 4dmartialArts@6", "DC wis"],
  "classFeature:abjure foes|paladin|xphb|9|xphb": ["spell DC cha"],
  "subclassFeature:turn the unholy|paladin|phb|devotion|phb|3|phb": ["spell DC cha"],
  "subclassFeature:nature's wrath|paladin|xphb|ancients|xphb|3|xphb": ["spell DC cha"],
  "subclassFeature:nature's wrath|paladin|phb|ancients|phb|3|phb": ["spell DC cha"],
  "subclassFeature:turn the faithless|paladin|phb|ancients|phb|3|phb": ["spell DC cha"],
  "subclassFeature:abjure enemy|paladin|phb|vengeance|phb|3|phb": ["spell DC cha"],
  "subclassFeature:avenging angel|paladin|xphb|vengeance|xphb|20|xphb": ["spell DC cha"],
  "subclassFeature:avenging angel|paladin|phb|vengeance|phb|20|phb": ["spell DC cha"],
  "subclassFeature:dao's crush|paladin|xphb|noble genies|frhof|3|frhof": ["spell DC cha"],
  "subclassFeature:marid's surge|paladin|xphb|noble genies|frhof|3|frhof": ["spell DC cha"],
  "subclassFeature:champion challenge|paladin|phb|crown|scag|3|scag": ["spell DC cha"],
  "subclassFeature:abjure the extraplanar|paladin|phb|watchers|tce|3|tce": ["spell DC cha"],
  "subclassFeature:mortal bulwark|paladin|phb|watchers|tce|20|tce": ["spell DC cha"],
  "subclassFeature:conquering presence|paladin|phb|conquest|xge|3|xge": ["spell DC cha"],
  "subclassFeature:control undead|paladin|phb|oathbreaker|dmg|3|dmg": ["spell DC cha"],
  "subclassFeature:dreadful aspect|paladin|phb|oathbreaker|dmg|3|dmg": ["spell DC cha"],
  "subclassFeature:inspiring smite|paladin|xphb|glory|xphb|3|xphb": ["2d8@3 +classLevel"],
  "subclassFeature:inspiring smite|paladin|phb|glory|tce|3|tce": ["2d8@3 +classLevel"],
  "subclassFeature:turn the tide|paladin|phb|crown|scag|3|scag": ["1d6@3 +cha"],
  "subclassFeature:elemental rebuke|paladin|xphb|noble genies|frhof|15|frhof": ["2d10@15 +cha", "spell DC cha"],
  "subclassFeature:vigilant rebuke|paladin|phb|watchers|tce|15|tce": ["2d8@15 +cha"],
  "subclassFeature:dread lord|paladin|phb|oathbreaker|dmg|20|dmg": ["3d10@20 +cha", "Attack cha"],
  "classFeature:improved death coil|death knight|wow|14|wow": ["spell DC cha"],
  "subclassFeature:runic mastery|death knight|wow|ebon blade|wow|15|wow": ["spell DC cha"],
  "subclassFeature:intoxicated frenzy|monk|xphb|mystic brews|wow|17|wow": ["DC wis"],
  "subclassFeature:ascendant aspect|monk|phb|ascendant dragon|ftd|17|ftd": ["DC wis"],
  "subclassFeature:focused strike|monk|xphb|mystic arts|au|11|au": ["DC wis"],
  "classFeature:heightened focus|monk|xphb|10|xphb": ["Patient Defense 2dmartialArts@10"],
  "subclassFeature:flurry of healing and harm|monk|xphb|mercy|xphb|11|xphb": ["1dmartialArts@11 +wis"],
  "subclassFeature:elemental epitome|monk|xphb|elements|xphb|17|xphb": ["1dmartialArts@17"],
  "classFeature:cunning strike|rogue|xphb|5|xphb": ["DC dex"],
  "classFeature:poison (cost: 1d6)|rogue|xphb|5|xphb": ["DC dex"],
  "classFeature:trip (cost: 1d6)|rogue|xphb|5|xphb": ["DC dex"],
  "classFeature:daze (cost: 2d6)|rogue|xphb|14|xphb": ["DC dex"],
  "classFeature:knock out (cost: 6d6)|rogue|xphb|14|xphb": ["DC dex"],
  "classFeature:obscure (cost: 3d6)|rogue|xphb|14|xphb": ["DC dex"],
  "subclassFeature:envenom weapons|rogue|xphb|assassin|xphb|13|xphb": ["DC dex"],
  "subclassFeature:strike fear|rogue|xphb|scion of the three|frhof|9|frhof": ["DC dex"],
  "subclassFeature:panache|rogue|xphb|swashbuckler|wow|9|wow": ["DC dex"],
  "subclassFeature:spell thief|rogue|xphb|arcane trickster|xphb|17|xphb": ["spell DC int"],
  "subclassFeature:death strike|rogue|xphb|assassin|xphb|17|xphb": ["DC dex"],
  "subclassFeature:death strike|rogue|phb|assassin|phb|17|phb": ["DC dex"],
  "subclassFeature:rend mind|rogue|xphb|soulknife|xphb|17|xphb": ["DC dex"],
  "subclassFeature:rend mind|rogue|phb|soulknife|tce|17|tce": ["DC dex"],
  "subclassFeature:elk|barbarian|phb|totem warrior|phb|14|scag": ["1d12@14 +str", "DC str"],
  "subclassFeature:arcane shot options|fighter|phb|arcane archer|xge|3|xge": ["DC int"],
  "feat:actor|xphb": ["DC cha"],
  "feat:boon of terror|frhof": ["DC cha"],
  "feat:cult of the dragon initiate|frhof": ["DC wis"],
  "feat:shield master|xphb": ["DC str"],
  "feat:strike of the giants|bgg": ["DC str/con"],
  "feat:strike of the giants; cloud|bgg": ["DC str/con"],
  "feat:strike of the giants; frost|bgg": ["DC str/con"],
  "feat:strike of the giants; hill|bgg": ["DC str/con"],
  "feat:strike of the giants; stone|bgg": ["DC str/con"],
  "feat:strike of the giants; storm|bgg": ["DC str/con"],
  "feat:ember of the fire giant|bgg": ["DC str/con/wis of Ember of the Fire Giant"],
  "feat:fairy trickster|frhof": ["DC dex/cha of Fairy Trickster"],
  "feat:fury of the frost giant|bgg": ["DC str/con/wis of Fury of the Frost Giant"],
  "feat:genie magic|frhof": ["Wish Magic spell level 1@1 2@11 3@17", "DC int/wis/cha of Genie Magic"],
  "feat:gift of the gem dragon|ftd": ["DC int/wis/cha of Gift of the Gem Dragon"],
  "feat:keenness of the stone giant|bgg": ["DC str/con/wis of Keenness of the Stone Giant"],
  "feat:knight of the sword|dsotdq": ["DC int/wis/cha of Knight of the Sword"],
  "feat:mythal touched|frhof": ["DC int/wis/cha of Mythal Touched"],
  "feat:poisoner|xphb": ["DC dex/int of Poisoner"],
  "feat:soul of the storm giant|bgg": ["DC str/wis/cha of Soul of the Storm Giant"],
  "feat:telekinetic|xphb": ["DC int/wis/cha of Telekinetic"],
  "feat:telekinetic|tce": ["DC int/wis/cha of Telekinetic"],
  "feat:elemental familiar|au": ["DC int/wis/cha of Familiar Friend"],
  "lineage:fallen|aasimar|vgm|vgm": ["Necrotic Shroud DC cha from 3"],
  "feat:martial adept|phb": ONE_MANEUVER,
  "optionalFeature:superior technique|tce": ONE_MANEUVER,
};

/** Records whose values are a die by class level alone. */
const DIE_TABLES: Readonly<Record<string, string>> = {
  "subclassFeature:arcane jolt|artificer|efa|battle smith|efa|9|efa": "2d6@1 4d6@15",
  "subclassFeature:arcane jolt|artificer|tce|battle smith|tce|9|tce": "2d6@1 4d6@15",
  "subclassFeature:warrior of the gods|barbarian|xphb|zealot|xphb|3|xphb": "1d12@1",
  "classFeature:bardic inspiration|bard|phb|1|phb": "1d6@1 1d8@5 1d10@10 1d12@15",
  "classFeature:bardic inspiration|bard|xphb|1|xphb": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:spirits from beyond|bard|xphb|spirits|rhw|3|rhw": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:tales from beyond|bard|phb|spirits|vrgr|3|vrgr": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:moon's inspiration|bard|xphb|moon|frhof|3|frhof": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:combat inspiration|bard|xphb|valor|xphb|3|xphb": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:combat inspiration|bard|phb|valor|phb|3|phb": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:mote of potential|bard|phb|creation|tce|3|tce": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:unsettling words|bard|phb|eloquence|tce|3|tce": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:infectious inspiration|bard|phb|eloquence|tce|14|tce": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:defensive flourish|bard|phb|swords|xge|3|xge": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:slashing flourish|bard|phb|swords|xge|3|xge": "1d6@1 1d8@5 1d10@10 1d12@15",
  "subclassFeature:psychic blades|bard|phb|whispers|xge|3|xge": "2d6@1 3d6@5 5d6@10 8d6@15",
  "classFeature:song of rest (d6)|bard|phb|2|phb": "1d6@1 1d8@9 1d10@13 1d12@17",
  "classFeature:divine strike|cleric|xphb|7|xphb": "1d8@1 2d8@14",
  "classFeature:primal strike|druid|xphb|7|xphb": "1d8@1 2d8@15",
  "classFeature:foe slayer|ranger|xphb|20|xphb": "1d10@1",
  "classFeature:favored foe|ranger|phb|1|tce": "1d4@1 1d6@6 1d8@14",
  "subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb": "2d6@1 2d8@11",
  "subclassFeature:superior hunter's prey|ranger|xphb|hunter|xphb|11|xphb": "1d6@1 1d10@20",
  "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd": "8d6@1 10d6@15",
  "subclassFeature:land's aid|druid|xphb|land|xphb|3|xphb": "2d6@1 3d6@10 4d6@14",
  "subclassFeature:spreading spores|druid|phb|spores|tce|10|tce": "2d8@1 2d10@14",
  "subclassFeature:halo of spores|druid|phb|spores|tce|2|tce": "1d4@1 1d6@6 1d8@10 1d10@14",
  "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce": "1d6@1 1d8@5 1d10@11 1d12@17",
  "subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce": "1d6@1 1d8@5 1d10@11 1d12@17",
  "subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au": "1d6@1 1d8@10 1d10@15 1d12@18",
  "subclassFeature:wails from the grave|rogue|xphb|phantom|rhw|3|rhw": "1d6@1 2d6@5 3d6@9 4d6@13 5d6@17",
  "subclassFeature:wails from the grave|rogue|phb|phantom|tce|3|tce": "1d6@1 2d6@5 3d6@9 4d6@13 5d6@17",
  "subclassFeature:death's friend|rogue|xphb|phantom|rhw|17|rhw": "5d6@1",
  "subclassFeature:death's friend|rogue|phb|phantom|tce|17|tce": "5d6@1",
  "classFeature:inspiring help|expert sidekick|tce|11|tce": "1d6@1 2d6@20",
  "classFeature:sneak attack|rogue|phb|1|phb": "1d6@1 2d6@3 3d6@5 4d6@7 5d6@9 6d6@11 7d6@13 8d6@15 9d6@17 10d6@19",
};

/** EFA pp. 39-45: each Mark's trait die, and the Greater Mark that changes it. */
const MARKS: ReadonlyArray<[mark: string, greater: string, trait: string]> = [
  ["aberrant dragonmark", "greater aberrant mark", "Aberrant Fortitude"],
  ...([["detection", "Deductive Intuition"], ["finding", "Hunter's Intuition"], ["handling", "Wild Intuition"], ["healing", "Medical Intuition"],
    ["hospitality", "Ever Hospitable"], ["making", "Artisan's Intuition"], ["passage", "Intuitive Motion"], ["scribing", "Gifted Scribe"],
    ["sentinel", "Sentinel's Intuition"], ["shadow", "Cunning Intuition"], ["storm", "Windwright's Intuition"], ["warding", "Warder's Intuition"],
  ] as const).map(([name, trait]): [string, string, string] => [`mark of ${name}`, `greater mark of ${name}`, trait]),
];

const cached = existsSync(join(data, "races.json"));

describe.skipIf(!cached)("printed dice, save DCs and attack bonuses", () => {
  // A skipped describe still runs its body, so the records are read only when they are there.
  const rows = new Map(cached ? pinnedRows().map(row => [row.key, row]) : []);
  const values = (key: string) => (rows.get(key)!.content.metadata.featureValues ?? []).map(written);

  test("each reviewed record still exists", () => {
    expect(FEATURE_VALUE_KEYS.filter(key => !rows.has(key))).toEqual([]);
  });

  test("each record holds the printed values", () => {
    expect(Object.fromEntries(Object.keys(PRINTED).map(key => [key, values(key)]))).toEqual(PRINTED);
    expect(Object.fromEntries(Object.keys(DIE_TABLES).map(key => [key, dieSteps(rows.get(key)!)]))).toEqual(DIE_TABLES);
    for (const [mark, greater, trait] of MARKS) {
      const save = greater === "greater mark of handling" ? ["DC wis"] : [];
      expect([values(`feat:${mark}|efa`), values(`feat:${greater}|efa`)]).toEqual([[`${trait} 1d4@1`], [`^${trait} 1d6@1`, ...save]]);
    }
  });

  test("a lineage that prints its species' breath takes its values", () => {
    const lineages = [...rows.values()].filter(row => row.kind === "lineage" && /\|dragonborn( \((chromatic|gem|metallic)\))?\|(xphb|phb|ftd)\|/.test(row.key));
    expect(lineages.length).toBeGreaterThan(50);
    for (const row of lineages) {
      expect([row.key, (row.content.metadata.featureValues ?? []).map(written)]).toEqual([row.key, row.key.split("|")[2] === "phb" ? BREATH_2014 : BREATH]);
    }
  });

  test("the other revelations of an MPMM Aasimar print no save", () => {
    expect(["radiant consumption", "radiant soul"].map(name => values(`lineage:aasimar; ${name}|aasimar|mpmm|mpmm`))).toEqual([[HEALING_HANDS], [HEALING_HANDS]]);
  });

  test("no other record holds a value, and every value passes the option check", () => {
    const listed = new Set([...Object.keys(PRINTED), ...Object.keys(DIE_TABLES), ...MARKS.flatMap(([mark, greater]) => [`feat:${mark}|efa`, `feat:${greater}|efa`])]);
    const extra = [...rows.values()].filter(row => row.content.metadata.featureValues && !listed.has(row.key) && row.kind !== "lineage").map(row => row.key);
    expect(extra).toEqual([]);
    const holding = [...listed].map(key => rows.get(key)!).filter(row => row.content.metadata.featureValues);
    for (const row of holding) {
      const found = row.content.metadata.featureValues!;
      expect(found.every(isPcFeatureValue)).toBe(true);
      expect(validatePcCatalogOption({ kind: row.kind, name: row.name, description: "Rules.", level: row.level, metadata: { featureValues: found } } as never))
        .toMatchObject({ ok: true });
    }
  });
});
