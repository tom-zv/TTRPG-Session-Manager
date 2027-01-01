import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcAcquireRequest, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import { ID, previewClassRules } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

function fromBook(book: string, file: string, field: string, ...names: string[]) {
  const rows = JSON.parse(readFileSync(join(pinnedData, file), "utf8")) as Record<string, { name: string; source: string }[]>;
  return rows[field].filter(row => row.source === book && names.includes(row.name));
}

const records = fromBook.bind(null, "XPHB");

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
  async function warlockWithBlast(chosen: string) {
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
      picks(blast.choices.find(choice => choice.kind === "spell")!.key, ["new", chosen, { spellId: id(chosen) }]),
    ] }]);
    expect(sheet.build.features.find(row => row.source.catalogId === blast.id)).toMatchObject({
      classId: ID, choices: [{ key: "spell-rule-1-1", selections: [{ spellId: id(chosen) }] }],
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
    return { app, sheet };
  }

  test.each(["Chill Touch", "Toll the Dead"])("an invocation takes %s, from the class or from the Tome", async chosen => {
    const { sheet } = await warlockWithBlast(chosen);
    expect(sheet.calculated.spells.filter(row => row.name === chosen)).toHaveLength(1);
  });

  test("a Chthonic Tiefling uses Wisdom and no invocation even with a second Warlock grant of Chill Touch", async () => {
    const { app } = await warlockWithBlast("Chill Touch");
    await app.load({ races: records("races.json", "race", "Tiefling") });
    const species = await app.option("species", "Tiefling");
    const legacy = await app.option("lineage", "Tiefling – Chthonic Legacy");
    await spells("Thaumaturgy");
    const start = await app.read();
    start.build.species = pcBuildOrigin(species);
    const sheet = await app.saved([
      { ...app.asks(start, species, [picks("lineage", ["new", legacy.name, { catalogId: legacy.id }])]), classId: undefined },
      { ...benefits(app.asks(start, legacy, [picks("spellcasting-ability", ["wis", "Wisdom"])])), classId: undefined },
    ], { build: start.build });
    const feature = sheet.build.features.find(row => row.source.catalogId === legacy.id)!;
    const source = sheet.build.spellSources.find(row => row.featureId === feature.id)!;
    expect(source.classId).toBeUndefined();
    expect(sheet.calculated.spells.filter(row => row.name === "Chill Touch")).toHaveLength(2);
    expect(sheet.calculated.spells.find(row => row.sourceId === source.id && row.name === "Chill Touch")).toMatchObject({
      sourceId: source.id, ability: "wis", prepared: true, magic: { school: "necromancy", attack: true },
    });
  });

  test("a Sea Druid prepares Ray of Frost and Shatter as Druid spells", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["druid", "XPHB", "Sea|XPHB"]), throughLevel: 3 });
    const druid = await app.option("class", "Druid");
    const sea = await app.option("subclass", "Circle of the Sea");
    const id = await spells("Ray of Frost", "Fog Cloud", "Gust of Wind", "Shatter", "Thunderwave");
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, druid, 3);
    build.classes[0].origin = pcBuildOrigin(druid);
    build.classes[0].subclass = pcBuildOrigin(sea);
    const sheet = await app.saved([...acquire, app.asks({ ...start, build: previewClassRules(build, druid) }, sea)], { build });
    const source = sheet.build.spellSources.find(row => row.classId === ID)!;
    const shatter = sheet.calculated.spells.find(row => row.spellId === id("Shatter"))!;
    expect(shatter).toMatchObject({ sourceId: source.id, ability: "wis", druidGrant: "circle", prepared: true });
    expect(sheet.calculated.spells.find(row => row.spellId === id("Ray of Frost"))).toMatchObject({
      sourceId: source.id, ability: "wis", prepared: true, magic: { school: "evocation", damage: ["cold"], attack: true },
    });
  });
});

describe.skipIf(!existsSync(pinnedData))("Imported spell payments", () => {
  test.each(["Warlock", "Wizard", "Bard"] as const)("%s pays for an imported area spell", async name => {
    const app = await pinnedWorld({ classFile: pinnedClasses([name.toLowerCase(), "XPHB"]), throughLevel: 5 });
    const klass = await app.option("class", name);
    const pact = name === "Warlock";
    const id = await spells("Shatter", ...(pact ? ["Arms of Hadar", "Thunderclap", "Gust of Wind"] : []));
    const start = await app.read();
    const { build, acquire: levels } = app.levelTo(start, klass, 5);
    const acquire: PcAcquireRequest[] = [...levels];
    build.classes[0].origin = pcBuildOrigin(klass);
    build.classes[0].hitDie = name === "Wizard" ? 6 : 8;
    const sourceId = "class-list" as PcSpellSourceId;
    const titles = pact ? ["Arms of Hadar", "Shatter"] : ["Shatter"];
    const rows = titles.map(title => ({ id: (title === "Shatter" ? "shatter" : "arms") as PcSpellId,
      spellId: id(title), name: title, level: title === "Shatter" ? 2 : 1, availability: "preparable" as const,
      ...(name === "Wizard" ? { inSpellbook: true } : {}) }));
    build.spellSources.push({ id: sourceId, classId: ID, origin: pcCatalogOrigin(klass), spells: rows });
    const picked = { ...build, levels: build.levels.map(entry => ({ ...entry,
      spells: rows.filter(row => entry.level === (row.level === 1 ? 1 : 3)).map(row => row.spellId) })) };
    if (pact) {
      // Revised Warlocks need a list expansion for Shatter. The feat's Wisdom belongs to its own spells.
      await app.refused(acquire, { build: picked });
      await app.load({ feats: fromBook("EFA", "feats.json", "feat", "Mark of Storm") });
      const mark = await app.option("feat", "Mark of Storm");
      acquire.push(app.asks({ ...start, build: picked }, mark, [picks("spellcasting-ability", ["wis", "Wisdom"])]));
    }
    let sheet = await app.saved(acquire, { build: picked });
    for (const row of rows) {
      const target = { sourceId, spellId: row.id };
      const spell = sheet.calculated.spells.find(spell => spell.id === row.id)!;
      const damage = row.level === 1 ? "necrotic" : "thunder";
      expect(spell).toMatchObject({
        sourceId, spellId: row.spellId, source: "XPHB", eligible: true, ability: name === "Wizard" ? "int" : "cha",
        magic: { school: row.level === 1 ? "conjuration" : "evocation", damage: [damage] },
      });
      if (!spell.prepared) {
        await app.command({ kind: "setPrepared", ...target, prepared: true, expected: sheet.revisions }).expect(200);
        sheet = await app.read();
      }
      const poolId = pact ? `pact:${ID}` : name === "Wizard" ? "slot:3" : "slot:2";
      const pool = sheet.calculated.pools.find(pool => pool.id === poolId)!;
      const castLevel = name === "Bard" ? 2 : 3;
      expect(pool.slotLevel).toBe(castLevel);
      const cast = { kind: "cast", ...target, expected: sheet.revisions };
      if (!pact) await app.command({ ...cast, payment: { kind: "slot", poolId: "slot:1" } }).expect(409);
      await app.command({ ...cast, payment: { kind: "slot", poolId } }).expect(200);
      const left = (current: PcSheet) => current.calculated.pools.find(pool => pool.id === poolId)!.current;
      const paid = await app.read();
      expect(left(paid)).toBe(left(sheet) - 1);
      sheet = paid;
    }
  });
});
