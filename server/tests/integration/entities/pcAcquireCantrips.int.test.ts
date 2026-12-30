import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcAcquireRequest, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

function records(file: string, field: string, ...names: string[]) {
  const rows = JSON.parse(readFileSync(join(pinnedData, file), "utf8")) as Record<string, { name: string; source: string }[]>;
  return rows[field].filter(row => row.source === "XPHB" && names.includes(row.name));
}

async function spells(...names: string[]) {
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results } = await import5eToolsSpells(records("spells/spells-xphb.json", "spell", ...names), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  return (name: string) => results.find(row => row.name === name)!.spellId!;
}

// The parent choice creates the feature. The child request takes only its benefits.
function benefits(request: PcAcquireRequest) {
  return { ...request, keys: request.keys.filter(key => !key.includes(":feature:")) };
}

describe.skipIf(!existsSync(pinnedData))("Imported cantrip grants", () => {
  test("a Warlock chooses Agonizing Blast on a learned Chill Touch without creating another copy", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["warlock", "XPHB"]), throughLevel: 2,
      optionalFeatures: records("optionalfeatures.json", "optionalfeature", "Agonizing Blast", "Pact of the Tome") });
    const warlock = await app.option("class", "Warlock");
    const blast = await app.option("optionalFeature", "Agonizing Blast");
    const tome = await app.option("optionalFeature", "Pact of the Tome");
    const id = await spells("Chill Touch", "Thunderclap", "Toll the Dead", "Ray of Frost");
    const spellId = id("Chill Touch");
    const { build, acquire } = app.levelTo(await app.read(), warlock, 2);
    build.classes[0].origin = pcBuildOrigin(warlock);
    build.spellSources.push({ id: "book" as PcSpellSourceId, origin: pcCatalogOrigin(warlock), classId: ID, spells: [
      { id: "touch" as PcSpellId, name: "Chill Touch", source: "XPHB", level: 0, availability: "learned", spellId },
    ] });
    const before = await app.saved(acquire, { build: { ...build, levels: [{ level: 1, classId: ID, spells: [spellId] }, { level: 2, classId: ID, spells: [] }] } });
    const select = (level: number, option: typeof blast) => {
      const question = warlock.choices.find(choice => choice.kind === "optionalFeature" && choice.level === level)!;
      const request = app.asks(before, warlock, [picks(question.key, ["new", option.name, { catalogId: option.id }])]);
      return { ...request, keys: request.keys.filter(key => key.includes(`:choice.${question.key}.`)) };
    };
    const targets = ["Thunderclap", "Toll the Dead", "Ray of Frost"];
    const sheet = await app.saved([select(1, tome), benefits(app.asks(before, tome, [
      picks("spells-1-known-_-1", ...targets.map((name): [string, string, { spellId: number }] => [name, name, { spellId: id(name) }])),
    ])), select(2, blast), { optionId: blast.id, classId: ID, keys: [], selections: [
      picks(blast.choices.find(choice => choice.kind === "spell")!.key, ["new", "Chill Touch", { spellId }]),
    ] }]);
    expect(sheet.build.features.find(row => row.source.catalogId === blast.id)).toMatchObject({
      classId: ID, choices: [{ key: "spell-rule-1-1", selections: [{ spellId }] }],
    });
    expect(sheet.calculated.spells.filter(row => row.spellId === spellId)).toMatchObject([{
      id: "touch", sourceId: "book", ability: "cha", prepared: true, magic: { school: "necromancy", damage: ["necrotic"], attack: true },
    }]);
    const pact = sheet.build.features.find(row => row.source.catalogId === tome.id)!;
    expect(pact.classId).toBe(ID);
    const source = sheet.build.spellSources.find(row => row.featureId === pact.id)!;
    expect(source.classId).toBeUndefined();
    for (const name of targets) {
      expect(sheet.calculated.spells.find(row => row.spellId === id(name))).toMatchObject({
        sourceId: source.id, ability: "cha", prepared: true,
        magic: { school: name === "Toll the Dead" ? "necromancy" : "evocation" },
      });
    }
  });

  test("a Chthonic Tiefling casts Chill Touch with the chosen ability", async () => {
    const app = await pinnedWorld({ races: records("races.json", "race", "Tiefling") });
    const species = await app.option("species", "Tiefling");
    const legacy = await app.option("lineage", "Tiefling – Chthonic Legacy");
    const id = await spells("Chill Touch", "Thaumaturgy");
    const start = await app.read();
    start.build.species = pcBuildOrigin(species);
    const sheet = await app.saved([app.asks(start, species, [picks("lineage", ["new", legacy.name, { catalogId: legacy.id }])]),
      benefits(app.asks(start, legacy, [picks("spellcasting-ability", ["wis", "Wisdom"])]))], { build: start.build });
    const feature = sheet.build.features.find(row => row.source.catalogId === legacy.id)!;
    const source = sheet.build.spellSources.find(row => row.featureId === feature.id)!;
    expect(source.classId).toBeUndefined();
    expect(sheet.calculated.spells.find(row => row.spellId === id("Chill Touch"))).toMatchObject({
      sourceId: source.id, ability: "wis", prepared: true, magic: { school: "necromancy", attack: true },
    });
  });

  test("a Sea Druid prepares Ray of Frost as a Druid spell", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["druid", "XPHB", "Sea|XPHB"]), throughLevel: 3 });
    const druid = await app.option("class", "Druid");
    const sea = await app.option("subclass", "Circle of the Sea");
    const id = await spells("Ray of Frost", "Fog Cloud", "Gust of Wind", "Shatter", "Thunderwave");
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, druid, 3);
    build.classes[0].origin = pcBuildOrigin(druid);
    build.classes[0].subclass = pcBuildOrigin(sea);
    const sheet = await app.saved([...acquire, app.asks({ ...start, build }, sea)], { build });
    const source = sheet.build.spellSources.find(row => row.classId === ID)!;
    expect(sheet.calculated.spells.find(row => row.spellId === id("Ray of Frost"))).toMatchObject({
      sourceId: source.id, ability: "wis", prepared: true, magic: { school: "evocation", damage: ["cold"], attack: true },
    });
  });
});
