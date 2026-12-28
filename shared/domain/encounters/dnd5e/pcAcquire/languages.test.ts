import { describe, expect, test } from "vitest";
import type { PcBuild, PcLanguageTable } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { azerothLanguages, azerothRare, languageRolls, RARE_LANGUAGES, STANDARD_LANGUAGES } from "../pcLanguages.js";
import { classId, held } from "../pcMonk/monk.testSupport.js";
import { pcTrainingKey } from "../pcTraining.js";
import { acquire, option } from "./fixtures.testSupport.js";
import { pcAcquireChoices } from "./choices.js";

const language = (label: string): PcCatalogValue => ({ label, category: "language", value: "language:" + pcTrainingKey(label) });
const detail = (names: string[]) => option(737, "subclassFeature", "Draconic Disciple", { source: "FTD", origin: "imported",
  choices: [{ key: "language-1", label: "Choose 1 language", count: 1, kind: "proficiency", values: names.map(language) }],
});
const legacy = detail([...STANDARD_LANGUAGES["2014"], ...RARE_LANGUAGES["2014"]]);
const disciple = { ...legacy, metadata: { monkRule: "disciple" as const } };
const monk = (table?: PcLanguageTable) => held(3, "dragon", ["disciple"], table ? { originLanguages: { table, learned: [] } } : {});
const context = (build: PcBuild) => ({ build, classId, characterLevel: 3, featureId: build.features.at(-1)!.id });
const offers = (build: PcBuild, option: PcCatalogOptionDetail = disciple) => {
  const [choice] = pcAcquireChoices(option, context(build));
  if (choice?.kind !== "proficiency") throw Error("no languages");
  return choice.values.map(v => v.label);
};

describe("Origin languages", () => {
  test("each d12 face and fixed language matches the three starting tables", () => {
    expect(languageRolls.standard).toEqual(["Common Sign Language", "Draconic", "Dwarvish", "Dwarvish", "Elvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Halfling", "Orc"]);
    expect(languageRolls.alliance).toEqual(["Common Sign Language", "Darnassian", "Darnassian", "Draconic", "Draenei", "Draenei", "Dwarven", "Dwarven", "Gnomish", "Hara'ni", "Pandaren", "Thalassian"]);
    expect(languageRolls.horde).toEqual(["Orcish Sign Language", "Draconic", "Goblin", "Forsaken", "Hara'ni", "Pandaren", "Shalassian", "Taur-ahe", "Taur-ahe", "Thalassian", "Vulpera", "Zandali"]);
    expect(azerothLanguages.unaffiliated).toEqual([...new Set(["Common", ...languageRolls.alliance, "Orcish", ...languageRolls.horde])]);
    expect(azerothRare).toHaveLength(15);
  });

  test("a Warcraft reprint alone keeps the 2024 pool for Tongue of Dragons, the older Monk keeps the old one", () => {
    const build = monk();
    build.classes[0].origin.book = "WoW";
    expect(offers(build)).toEqual([...STANDARD_LANGUAGES["2024"], ...RARE_LANGUAGES["2024"]]);
    build.classes[0].origin = { name: "Monk", book: "PHB" };
    expect(offers(build)).toEqual([...STANDARD_LANGUAGES["2014"], ...RARE_LANGUAGES["2014"]]);
  });

  test.each(["alliance", "horde", "unaffiliated"] as const)("%s includes the full rare list only for an unrestricted choice", table => {
    const build = monk(table);
    expect(offers(build)).toEqual([...azerothLanguages.unaffiliated, ...azerothRare]);
    expect(offers(build, detail(STANDARD_LANGUAGES["2024"]))).toEqual(azerothLanguages.unaffiliated);
    expect(offers(build, detail(RARE_LANGUAGES["2014"]))).toEqual(azerothRare);
    expect(offers(build, detail(["Elvish", "Vedalken"]))).toEqual(["Elvish", "Vedalken"]);
    expect(offers(build, { ...legacy, origin: "homebrew" })).toEqual(offers(monk(), legacy));
    build.training.languages.push("Primordial", "Deep Speech");
    expect(offers(build)).not.toContain("Kalimag");
    expect(offers(build)).not.toContain("Shath'Yar");
  });

  test("a rare choice is actual training and stays a valid held answer after changing tables", () => {
    const build = monk("horde");
    const pick = { key: "language:shath-yar", label: "Shath'Yar" };
    const selections = [{ key: "language-1", selections: [pick] }];
    const acquired = acquire(disciple, build, { ...context(build), selections });
    expect(acquired.build.training.languages).toEqual(["Shath'Yar"]);
    const changed = { ...acquired.build, originLanguages: { table: "standard" as const, learned: [] } };
    changed.features.at(-1)!.choices = selections;
    expect(offers(changed)).toContain("Shath'Yar");
    expect(offers(changed)).not.toContain("Deep Speech");
  });
});
