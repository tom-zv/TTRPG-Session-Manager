import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcAcquireRequest, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import { sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { bindPcUse, pcUseOffer } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { evidenceFor } from "src/services/encounters/dnd5e/prepareActionUse.js";
import { dnd5ePool } from "src/db.js";
import { ID } from "../../support/pcAcquireSetup.js";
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

type World = Awaited<ReturnType<typeof pinnedWorld>>;
async function binding(app: World, sheet: PcSheet, name: string, sourceId?: PcSpellSourceId) {
  const spell = sheet.calculated.spells.find(row => row.name === name && (!sourceId || row.sourceId === sourceId))!;
  const source = { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } as const;
  const offer = pcUseOffer(sheet, source, { from: "sheet" });
  const db = await dnd5ePool.getConnection();
  try {
    const evidence = await evidenceFor(db, { campaignId: app.campaign.id, userId: app.owner.user.id, isGm: false }, sheet, source);
    return { source, evidence, offer };
  } finally { db.release(); }
}

async function use(app: World, sheet: PcSheet, name: string, agonizing?: boolean) {
  const { source, evidence, offer } = await binding(app, sheet, name);
  const locked = bindPcUse(sheet, source, { kind: "none" }, evidence, agonizing);
  expect(offer).toMatchObject({ applies: true });
  expect(locked).toMatchObject({ ok: true, use: { fingerprint: "fingerprint" in offer && offer.fingerprint } });
  if (!locked.ok) throw new Error(locked.refusal.message);
  return locked.use.resolution;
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
    sheet.calculated.abilities.cha.modifier = 3;
    for (const name of targets.filter(name => name !== chosen)) {
      expect(await use(app, sheet, name)).not.toHaveProperty("agonizing");
    }
    for (const name of targets) {
      expect(sheet.calculated.spells.find(row => row.spellId === id(name))).toMatchObject({
        sourceId: source.id, ability: "cha", prepared: true,
        magic: { school: name === "Toll the Dead" ? "necromancy" : "evocation" },
      });
    }
    return { app, sheet };
  }

  test("the 2014 invocation leaves other cantrips alone without enabling the older bonus on Eldritch Blast", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["warlock", "PHB"]), throughLevel: 2,
      optionalFeatures: fromBook("PHB", "optionalfeatures.json", "optionalfeature", "Agonizing Blast") });
    const warlock = await app.option("class", "Warlock");
    const blast = await app.option("optionalFeature", "Agonizing Blast");
    const id = await spells("Fire Bolt", "Sacred Flame", "Eldritch Blast");
    const { build, acquire } = app.levelTo(await app.read(), warlock, 2);
    build.classes[0].origin = pcBuildOrigin(warlock);
    build.spellSources.push({ id: "known" as PcSpellSourceId, origin: pcCatalogOrigin(warlock), classId: ID, spells: [
      sheetSpell("fireBolt", "bolt", { spellId: id("Fire Bolt") }),
      sheetSpell("sacredFlame", "flame", { spellId: id("Sacred Flame") }),
      sheetSpell("eldritchBlast", "blast", { spellId: id("Eldritch Blast") }),
    ] });
    const before = await app.saved(acquire, { build });
    const sheet = await app.saved([app.asks(before, blast)]);
    expect(sheet.build.features.some(row => row.source.catalogId === blast.id)).toBe(true);
    expect(await use(app, sheet, "Fire Bolt")).toMatchObject({ kind: "attack", damage: [{ roll: { text: "1d10" } }] });
    expect(await use(app, sheet, "Sacred Flame")).toMatchObject({ kind: "save", damage: { roll: { text: "1d8" } } });
    const { offer, evidence, source } = await binding(app, sheet, "Eldritch Blast");
    expect(offer).toMatchObject({ code: "modified" });
    expect(bindPcUse(sheet, source, { kind: "none" }, evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
  });

  test("a direct Warlock grant adds Charisma once even to a critical Chill Touch", async () => {
    const { app, sheet } = await warlockWithBlast("Chill Touch");
    expect(await use(app, sheet, "Chill Touch")).toMatchObject({
      kind: "attack", melee: true, agonizing: 3, damage: [{ critical: { text: "2d10+3" } }],
    });
    expect(await use(app, sheet, "Chill Touch", false)).toMatchObject({ damage: [{ critical: { text: "2d10" } }] });
  });

  test("both Toll the Dead dice can use the bonus only with a verified Tome grant", async () => {
    const { app, sheet } = await warlockWithBlast("Toll the Dead");
    expect(await use(app, sheet, "Toll the Dead")).toMatchObject({
      kind: "save", agonizing: 3, damage: { roll: { text: "1d8+3" }, woundedRoll: { text: "1d12+3" } },
    });
    expect(await use(app, sheet, "Toll the Dead", false)).toMatchObject({ damage: { woundedRoll: { text: "1d12" } } });
    const { evidence, source } = await binding(app, sheet, "Toll the Dead");
    if (!("spell" in evidence)) throw new Error("Expected a spell record");
    expect(bindPcUse(sheet, source, { kind: "none" }, { ...evidence, tome: null })).toMatchObject({ ok: false, refusal: { code: "modified" } });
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
    sheet.calculated.abilities.cha.modifier = 3;
    expect(sheet.calculated.spells.filter(row => row.name === "Chill Touch")).toHaveLength(2);
    const lineage = await binding(app, sheet, "Chill Touch", source.id);
    expect(lineage.offer).toMatchObject({ applies: true });
    expect(bindPcUse(sheet, lineage.source, { kind: "none" }, lineage.evidence)).toMatchObject({
      ok: true, use: { resolution: { kind: "attack", melee: true, damage: [{ roll: { text: "1d10" } }] } },
    });
    expect(sheet.calculated.spells.find(row => row.sourceId === source.id && row.name === "Chill Touch")).toMatchObject({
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
    expect(await use(app, sheet, "Ray of Frost")).toMatchObject({ kind: "attack", damage: [{ damageType: "cold" }] });
    expect(sheet.calculated.spells.find(row => row.spellId === id("Ray of Frost"))).toMatchObject({
      sourceId: source.id, ability: "wis", prepared: true, magic: { school: "evocation", damage: ["cold"], attack: true },
    });
  });
});
