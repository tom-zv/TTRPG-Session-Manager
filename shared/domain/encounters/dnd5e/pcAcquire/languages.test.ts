import { describe, expect, test } from "vitest";
import type { PcBuild, PcLanguageTable } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { azerothLanguages, azerothRare, languageRolls, RARE_LANGUAGES, STANDARD_LANGUAGES } from "../pcLanguages.js";
import { classId, held } from "../pcMonk/monk.testSupport.js";
import { pcTrainingKey } from "../pcTraining.js";
import { acquire, classOf, option, withClass } from "./fixtures.testSupport.js";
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

describe("Demon Hunter Deft Explorer", () => {
  const hero = option(800, "class", "Demon Hunter", { origin: "imported", source: "WoW" });
  const pool = [...STANDARD_LANGUAGES["2024"], ...RARE_LANGUAGES["2024"], "Moonkin", "Quilboar"];
  const question = { kind: "proficiency" as const, key: "language-1", label: "Choose 2 languages", count: 2, values: pool.map(language) };
  const explorer = option(801, "classFeature", "Deft Explorer", {
    origin: "imported", source: "WoW", parent: hero, level: 2, choices: [question],
  });
  const character = (parent = hero) => withClass(classOf({
    level: 2, origin: { catalogId: parent.id, name: parent.name, book: parent.source, choices: [] },
  }));
  const choices = (build: PcBuild, patch: Partial<PcCatalogOptionDetail> = {}) =>
    pcAcquireChoices({ ...explorer, ...patch }, { build, characterLevel: 2, classId: build.classes[0].id });

  test.each([undefined, "standard", "alliance", "horde", "unaffiliated"] as const)("offers both Warcraft tables with Origin %s", table => {
    const build = character();
    if (table) build.originLanguages = { table, learned: [] };
    expect(choices(build)).toEqual([{ ...question, values: [...azerothLanguages.unaffiliated, ...azerothRare].map(language) }]);
    build.training.languages.push("Primordial", "Deep Speech");
    const [offered] = choices(build);
    if (offered.kind !== "proficiency") throw Error("no languages");
    expect(offered.values.map(value => value.label)).toEqual([...azerothLanguages.unaffiliated, ...azerothRare]
      .filter(label => label !== "Kalimag" && label !== "Shath'Yar"));
  });

  test("other printings, owners, named lists and edited choices keep their own offers", () => {
    const build = character();
    for (const parent of [
      { ...hero, name: "Ranger", source: "XPHB" }, { ...hero, name: "Hunter" }, { ...hero, name: "Death Knight" },
      { ...hero, origin: "homebrew" as const }, { ...hero, origin: "edited" as const },
    ]) expect(choices(character(parent), { parent })).toEqual([question]);
    expect(choices(character({ ...hero, id: 802 }))).toEqual([question]);
    for (const patch of [{ name: "Other feature" }, { level: 3 }, { source: "XPHB" },
      { origin: "edited" as const }, { origin: "homebrew" as const }]) expect(choices(build, patch)).toEqual([question]);
    const named = { ...question, values: ["Eredun", "Nathrezim", "Moonkin"].map(language) };
    expect(choices(build, { choices: [named] })).toEqual([named]);
  });

  test("an explicit different class takes precedence over the Demon Hunter parent", () => {
    const build = character();
    build.classes.push(classOf({ id: classId }));
    expect(pcAcquireChoices(explorer, { build, classId, characterLevel: 5 })).toEqual([question]);
  });

  test("an edited list with all the standard entries but only some Warcraft names stays restricted", () => {
    const edited = { ...explorer, origin: "edited" as const, deftExplorer: "demonHunter" as const };
    const persisted = [{ key: question.key, selections: [{ key: "language:titan", label: "Titan" }] }];
    expect(pcAcquireChoices(edited, { build: character(), characterLevel: 2, persisted })).toEqual([question]);
  });
});
