import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcAcquireRequest, PcFeatureId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import { feature, sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { spellCopyText, spellRecordText } from "shared/domain/encounters/dnd5e/useAction/source.js";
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
  const locked = bindPcUse(sheet, source, { kind: "none" }, evidence, { agonizing });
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

  test("a Sea Druid prepares Ray of Frost and Shatter as Druid spells", async () => {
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
    const shatter = sheet.calculated.spells.find(row => row.spellId === id("Shatter"))!;
    expect(shatter).toMatchObject({ sourceId: source.id, ability: "wis", druidGrant: "circle", prepared: true });
    const grant = await binding(app, sheet, "Shatter", source.id);
    expect(grant.offer).toMatchObject({ applies: true });
    expect(bindPcUse(sheet, grant.source, { kind: "slot", poolId: "slot:2", marked: false }, grant.evidence)).toMatchObject({
      ok: true, use: { resolution: { kind: "save", ability: "con", dc: shatter.dc, damage: { roll: { text: "3d8" } } } },
    });
    expect(await use(app, sheet, "Ray of Frost")).toMatchObject({ kind: "attack", damage: [{ damageType: "cold" }] });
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
      const { source, offer, evidence } = await binding(app, sheet, row.name, sourceId);
      if (!("spell" in evidence) || !evidence.spell) throw new Error("Expected an imported spell");
      expect(spellCopyText(spell)).toBe(spellRecordText(evidence.spell));
      const poolId = pact ? `pact:${ID}` : name === "Wizard" ? "slot:3" : "slot:2";
      const pool = sheet.calculated.pools.find(pool => pool.id === poolId)!;
      const castLevel = name === "Bard" ? 2 : 3;
      expect(pool.slotLevel).toBe(castLevel);
      expect(offer).toMatchObject({ applies: true });
      const payment = { kind: "slot", poolId: pool.id, marked: false } as const;
      expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({
        ok: true, use: { castLevel, resolution: { kind: "save", ability: row.level === 1 ? "str" : "con", dc: spell.dc,
          damage: { roll: { text: row.level === 1 ? "4d6" : name === "Bard" ? "3d8" : "4d8" } } } },
      });
      const other = { ...spell, sourceId: "another-grant" as PcSpellSourceId };
      const mixed = { ...sheet, calculated: { ...sheet.calculated, spells: [...sheet.calculated.spells, other] } };
      expect(pcUseOffer(mixed, source, { from: "sheet" })).toMatchObject({ code: "ambiguous" });
      expect(bindPcUse(mixed, source, payment, evidence)).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
      const cast = { kind: "cast", ...target, expected: sheet.revisions };
      if (!pact) await app.command({ ...cast, payment: { kind: "slot", poolId: "slot:1" } }).expect(409);
      await app.command({ ...cast, payment: { kind: "slot", poolId } }).expect(200);
      const left = (current: PcSheet) => current.calculated.pools.find(pool => pool.id === poolId)!.current;
      const paid = await app.read();
      expect(left(paid)).toBe(left(sheet) - 1);
      sheet = paid;
    }
  });

  async function classSpellChoice(title: string, name: string, ability: string, hitDie: 6 | 8 | 10, level = 2) {
    const halfCaster = name === "Paladin" || name === "Ranger";
    const pickedAt = (level - 1) * (halfCaster ? 4 : 2) + 1;
    const throughLevel = Math.max(pickedAt, halfCaster ? 9 : 5);
    const app = await pinnedWorld({ classFile: pinnedClasses([name.toLowerCase(), "XPHB"]), throughLevel });
    const klass = await app.option("class", name);
    const spellId = (await spells(title))(title);
    const { build, acquire } = app.levelTo(await app.read(), klass, throughLevel);
    build.classes[0].origin = pcBuildOrigin(klass);
    build.classes[0].hitDie = hitDie;
    const sourceId = "class-list" as PcSpellSourceId;
    const id = "level-pick" as PcSpellId;
    build.spellSources.push({ id: sourceId, classId: ID, origin: pcCatalogOrigin(klass), spells: [
      { id, spellId, name: title, level, availability: "preparable", ...(name === "Wizard" ? { inSpellbook: true } : {}) },
    ] });
    let sheet = await app.saved(acquire, { build: { ...build, levels: build.levels.map(entry => ({
      ...entry, spells: entry.level === pickedAt ? [spellId] : [],
    })) } });
    expect(pcSpellMarks(sheet.build.classes[0].origin).filter(mark => mark.id === id)).toMatchObject([
      { line: "level", classLevel: true, level: pickedAt },
    ]);
    if (!sheet.calculated.spells.find(row => row.id === id)!.prepared) {
      await app.command({ kind: "setPrepared", sourceId, spellId: id, prepared: true, expected: sheet.revisions }).expect(200);
      sheet = await app.read();
    }
    const spell = sheet.calculated.spells.find(row => row.id === id)!;
    expect(spell).toMatchObject({ sourceId, spellId, source: "XPHB", ability, prepared: true, dc: expect.any(Number) });
    const { source, offer, evidence } = await binding(app, sheet, title, sourceId);
    expect(evidence).toMatchObject({ slotClass: { id: klass.id, name, source: "XPHB", origin: "imported" } });
    return { sheet, spell, source, offer, evidence };
  }

  // Who a cast at the chosen slot reaches, and what follows.
  const self = { who: "self", max: 1 }, one = { who: "creature", max: 1 }, two = { who: "creature", max: 2 }, three = { who: "creature", max: 3 }, another = { who: "other", max: 1 };
  const ten = { who: "creature", max: 10 }, area = { who: "creature", max: null };
  const lasts = { kind: "buff", lasting: { concentration: false } }, held = { kind: "buff", lasting: { concentration: true } };
  const storm = { kind: "save", damage: { roll: { text: "7d10" } } };
  // Said to a character with an Abjurer's ward features.
  const none: string[] = [], ward = ["A cast recharges a damaged Arcane Ward on the sheet. If you only marked the slot, update the ward there.", "Add Abjuration Adept's temporary HP by hand."];

  test.each([
    ["See Invisibility", 2, "Bard", "cha", 8, "Expert Divination", self, lasts, none],
    ["See Invisibility", 2, "Wizard", "int", 6, "The Third Eye", self, lasts, none],
    ["See Invisibility", 2, "Sorcerer", "cha", 6, "Mark of Detection", self, lasts, none],
    ["Expeditious Retreat", 1, "Warlock", "cha", 8, "Boon of Spell Recall", self, held, none],
    ["Expeditious Retreat", 1, "Wizard", "int", 6, "Empowered Transmutation", self, held, none],
    ["Expeditious Retreat", 1, "Sorcerer", "cha", 6, "Wild Magic Surge", self, held, none],
    ["Glibness", 8, "Bard", "cha", 8, undefined, self, lasts, none],
    ["Water Breathing", 3, "Wizard", "int", 6, "Gift of the Depths", ten, lasts, none],
    ["Water Breathing", 3, "Ranger", "wis", 10, undefined, ten, lasts, none],
    ["Water Breathing", 3, "Druid", "wis", 8, undefined, ten, lasts, none],
    ["Water Breathing", 3, "Sorcerer", "cha", 6, undefined, ten, lasts, none],
    ["Water Walk", 3, "Cleric", "wis", 8, undefined, ten, lasts, none],
    ["Water Walk", 3, "Ranger", "wis", 10, undefined, ten, lasts, none],
    ["Water Walk", 3, "Druid", "wis", 8, undefined, ten, lasts, none],
    ["Water Walk", 3, "Sorcerer", "cha", 6, undefined, ten, lasts, none],
    ["Invisibility", 2, "Warlock", "cha", 8, "Spell Recall", two, held, none],
    ["Greater Invisibility", 4, "Sorcerer", "cha", 6, "Wild Magic Surge", one, held, none],
    ["Mind Blank", 8, "Wizard", "int", 6, undefined, one, lasts, ward],
    ["Freedom of Movement", 4, "Ranger", "wis", 10, undefined, one, lasts, ward],
    ["Death Ward", 4, "Paladin", "cha", 10, undefined, one, lasts, ward],
    ["Gaseous Form", 3, "Warlock", "cha", 8, "Transmutation Adept", one, held, none],
    ["Mage Armor", 1, "Sorcerer", "cha", 6, undefined, one, lasts, ward],
    ["Fire Storm", 7, "Cleric", "wis", 8, "Sculpt Spells", area, storm, none],
    ["Fire Storm", 7, "Sorcerer", "cha", 6, "Careful Spell", area, storm, none],
    ["Fire Storm", 7, "Druid", "wis", 8, "Elemental Adept", area, storm, none],
    ["Protection from Poison", 2, "Ranger", "wis", 10, "Wild Magic Surge", one, lasts, ward],
    ["Protection from Poison", 2, "Cleric", "wis", 8, "Spell Recall", one, lasts, ward],
    ["Blur", 2, "Sorcerer", "cha", 6, "Wild Magic Surge", self, held, none],
    ["Mirror Image", 2, "Warlock", "cha", 8, "Spell Recall", self, lasts, none],
    ["Divine Favor", 1, "Paladin", "cha", 10, "Empowered Transmutation", self, lasts, none],
    ["Beacon of Hope", 3, "Cleric", "wis", 8, undefined, area, held, ward],
    ["Fire Shield", 4, "Druid", "wis", 8, undefined, self, lasts, none],
    ["Alter Self", 2, "Wizard", "int", 6, "Transmutation Adept", self, held, none],
    ["Comprehend Languages", 1, "Warlock", "cha", 8, "Expert Divination", self, lasts, none],
    ["Speak with Animals", 1, "Ranger", "wis", 10, "Expert Divination", self, lasts, none],
    ["Disguise Self", 1, "Bard", "cha", 8, "Boon of Spell Recall", self, lasts, none],
    ["Sanctuary", 1, "Cleric", "wis", 8, "Tides of Chaos", one, lasts, ward],
    ["Aura of Life", 4, "Paladin", "cha", 10, undefined, self, held, ward],
    ["Aura of Purity", 4, "Cleric", "wis", 8, undefined, self, held, ward],
    ["Circle of Power", 5, "Wizard", "int", 6, undefined, self, held, ward],
    ["Crusader's Mantle", 3, "Paladin", "cha", 10, undefined, self, held, none],
    ["Holy Aura", 8, "Cleric", "wis", 8, undefined, self, held, ward],
    ["Pass without Trace", 2, "Druid", "wis", 8, undefined, self, held, ward],
    ["Hex", 1, "Warlock", "cha", 8, "Spell Recall", one, held, none],
    ["Heroism", 1, "Paladin", "cha", 10, "Wild Magic Surge", three, held, none],
    ["Blink", 3, "Sorcerer", "cha", 6, "Empowered Transmutation", self, lasts, none],
    ["Detect Magic", 1, "Ranger", "wis", 10, "Expert Divination", self, held, none],
    ["Detect Evil and Good", 1, "Paladin", "cha", 10, "Expert Divination", self, held, none],
    ["Detect Poison and Disease", 1, "Druid", "wis", 8, "Expert Divination", self, held, none],
    ["Telepathy", 8, "Wizard", "int", 6, "Expert Divination", another, lasts, none],
  ] as const)("%s is available at rank %i from an ordinary %s level choice", async (title, rank, name, ability, hitDie, rider, targeting, resolution, wardNotes) => {
    const { sheet, source, evidence, offer } = await classSpellChoice(title, name, ability, hitDie, rank);
    const slot = name === "Warlock" ? `pact:${ID}` : `slot:${Math.max(3, rank)}`;
    const poolId = sheet.calculated.pools.find(pool => pool.id === slot)!.id;
    const payment = { kind: "slot", poolId, marked: false } as const;
    expect(offer).toMatchObject({ applies: true, timing: /^(?:Expeditious Retreat|Divine Favor|Sanctuary|Hex)$/.test(title) ? "bonus action" : "action" });
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: true, use: { targeting, resolution } });
    const abjurer = { ...sheet, build: { ...sheet.build, features: [...sheet.build.features,
      feature("arcane-ward", "Arcane Ward", ""), feature("adept", "Abjuration Adept", ""), feature("beguiling", "Beguiling Magic", ""),
      feature("share", "Share Spells", ""), feature("eldritch", "Eldritch Hex", "")] } };
    const warded = pcUseOffer(abjurer, source, { from: "sheet" });
    if ("code" in warded) throw new Error(warded.message);
    const byHand = warded.coverage.status === "assisted" ? warded.coverage.byHand : [];
    expect(byHand.filter(note => /Arcane Ward|Abjuration Adept/.test(note))).toEqual(wardNotes);
    // An Illusion or Enchantment benefit cast with a slot can set it off.
    expect(byHand.some(note => /Beguiling Magic/.test(note))).toBe(/^(?:Blur|Mirror Image|Disguise Self|Invisibility|Greater Invisibility|Glibness|Hex|Heroism)$/.test(title));
    expect(byHand.some(note => /Share Spells/.test(note))).toBe(resolution.kind === "buff" && targeting.who !== "other");
    expect(byHand.some(note => /Eldritch Hex/.test(note))).toBe(title === "Hex");
    const build = rider ? { ...sheet.build, features: [...sheet.build.features, feature("rider", rider, "")] } : sheet.build;
    const marked = bindPcUse({ ...sheet, build }, source, { ...payment, marked: true }, evidence);
    expect(marked).toMatchObject(rider ? { ok: false, refusal: { code: "modified" } }
      : { ok: true, use: { sheet: { kind: "alreadyMarked", poolId } } });
  });

  // One row per spell. Together they cover each class with slots of its own, Pact Magic and a changed cast.
  test.each([
    ["Sunburst", 8, "Druid", "wis", 8, "con", ["12d6"], "Radiant Soul"],
    ["Synaptic Static", 5, "Warlock", "cha", 8, "int", ["8d6"], "Spell Overload"],
    ["Mind Spike", 2, "Wizard", "int", 6, "wis", ["4d8"], "Expert Divination"],
    ["Faerie Fire", 1, "Bard", "cha", 8, "dex", [], "Boon of Spell Recall"],
    ["Slow", 3, "Wizard", "int", 6, "wis", [], "Transmutation Adept"],
    ["Confusion", 4, "Sorcerer", "cha", 6, "wis", [], "Wild Magic Surge"],
    ["Fear", 3, "Warlock", "cha", 8, "wis", [], "Spell Recall"],
    ["Flame Strike", 5, "Cleric", "wis", 8, "dex", ["5d6", "5d6"], "Elemental Adept"],
    ["Ice Storm", 4, "Druid", "wis", 8, "dex", ["2d10", "4d6"], "Furious Storm"],
    ["Meteor Swarm", 9, "Sorcerer", "cha", 6, "dex", ["20d6", "20d6"], "Careful Spell"],
    ["Destructive Wave", 5, "Paladin", "cha", 10, "con", ["5d6", "5d6"], "Enhanced Bond"],
    ["Charm Person", 1, "Bard", "cha", 8, "wis", [], "Spell Recall"],
    ["Charm Monster", 4, "Warlock", "cha", 8, "wis", [], "Wild Magic Surge"],
    ["Animal Friendship", 1, "Ranger", "wis", 10, "wis", [], "Tides of Chaos"],
    ["Banishment", 4, "Paladin", "cha", 10, "cha", [], "Boon of Spell Recall"],
    ["Calm Emotions", 2, "Bard", "cha", 8, "cha", [], "Spell Recall"],
    ["Command", 1, "Cleric", "wis", 8, "wis", [], "Tides of Chaos"],
    ["Compelled Duel", 1, "Paladin", "cha", 10, "wis", [], "Spell Recall"],
    ["Compulsion", 4, "Bard", "cha", 8, "wis", [], "Wild Magic Surge"],
    ["Dominate Beast", 4, "Druid", "wis", 8, "wis", [], "Spell Recall"],
    ["Dominate Person", 5, "Wizard", "int", 6, "wis", [], "Wild Magic Surge"],
    ["Dominate Monster", 8, "Sorcerer", "cha", 6, "wis", [], "Tides of Chaos"],
    ["Suggestion", 2, "Warlock", "cha", 8, "wis", [], "Boon of Spell Recall"],
    ["Mass Suggestion", 6, "Bard", "cha", 8, "wis", [], "Wild Magic Surge"],
    ["Crown of Madness", 2, "Warlock", "cha", 8, "wis", [], "Spell Recall"],
    ["Hypnotic Pattern", 3, "Bard", "cha", 8, "wis", [], "Wild Magic Surge"],
    ["Dissonant Whispers", 1, "Bard", "cha", 8, "wis", ["5d6"], "Wild Magic Surge"],
    ["Vitriolic Sphere", 4, "Sorcerer", "cha", 6, "dex", ["10d4"], "Elemental Affinity"],
    ["Phantasmal Killer", 4, "Bard", "cha", 8, "wis", ["4d10"], "Spell Recall"],
    ["Disintegrate", 6, "Wizard", "int", 6, "dex", ["10d6+40"], "Empowered Transmutation"],
    ["Harm", 6, "Cleric", "wis", 8, "con", ["14d6"], "Inescapable Destruction"],
    ["Finger of Death", 7, "Sorcerer", "cha", 6, "con", ["7d8+30"], "Careful Spell"],
    ["Befuddlement", 8, "Druid", "wis", 8, "int", ["10d12"], "Wild Magic Surge"],
    ["Weird", 9, "Wizard", "int", 6, "wis", ["10d10"], "Overchannel"],
  ] as const)("%s asks its save from an ordinary rank %i %s choice", async (title, rank, name, ability, hitDie, save, dice, rider) => {
    const { sheet, spell, source, evidence, offer } = await classSpellChoice(title, name, ability, hitDie, rank);
    const castLevel = Math.max(3, rank);
    const poolId = sheet.calculated.pools.find(pool => pool.id === (name === "Warlock" ? `pact:${ID}` : `slot:${castLevel}`))!.id;
    const payment = { kind: "slot", poolId, marked: false } as const;
    expect(offer).toMatchObject({ applies: true, timing: title === "Compelled Duel" ? "bonus action" : "action" });
    const bound = bindPcUse(sheet, source, payment, evidence);
    if (!bound.ok) throw new Error(bound.refusal.message);
    expect(bound.use).toMatchObject({ castLevel, resolution: { kind: "save", ability: save, dc: spell.dc } });
    const damage = bound.use.resolution.kind === "save" ? bound.use.resolution.damage : undefined;
    expect(damage ? [damage.roll, ...(damage.others ?? []).map(part => part.roll)].map(roll => roll.text) : []).toEqual(dice);
    const noted = bindPcUse({ ...sheet, build: { ...sheet.build, features: [...sheet.build.features,
      feature("illusions", "Improved Illusions", ""), feature("psychic", "Psychic Spells", "")] } }, source, payment, evidence);
    const notes = noted.ok && noted.use.coverage.status === "assisted" ? noted.use.coverage.byHand : [];
    expect(notes.some(note => /Improved Illusions/.test(note))).toBe(/^(?:Phantasmal Killer|Weird)$/.test(title));
    expect(notes.includes("Use Damage for a change to Psychic damage.")).toBe(title === "Finger of Death");
    const changed = { ...sheet, build: { ...sheet.build, features: [...sheet.build.features, feature("rider", rider, "")] } };
    expect(bindPcUse(changed, source, { ...payment, marked: true }, evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
    const other = { ...spell, sourceId: "another-grant" as PcSpellSourceId };
    const mixed = { ...sheet, calculated: { ...sheet.calculated, spells: [...sheet.calculated.spells, other] } };
    expect(bindPcUse(mixed, source, payment, evidence)).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
  });

  test.each([
    ["Protection from Energy", 3, "Ranger", "wis", 10, undefined, true, false],
    ["Enhance Ability", 2, "Bard", "cha", 8, "Transmutation Adept", true, false],
    ["Stoneskin", 4, "Druid", "wis", 8, "Empowered Transmutation", true, true],
    ["True Seeing", 6, "Cleric", "wis", 8, "Expert Divination", false, true],
    ["Protection from Evil and Good", 1, "Wizard", "int", 6, "Wild Magic Surge", true, true],
  ] as const)("%s records a benefit from an ordinary rank %i %s choice", async (title, rank, name, ability, hitDie, rider, concentration, consumed) => {
    const { sheet, source, evidence, offer } = await classSpellChoice(title, name, ability, hitDie, rank);
    const castLevel = Math.max(3, rank);
    const poolId = sheet.calculated.pools.find(pool => pool.id === `slot:${castLevel}`)!.id;
    const payment = { kind: "slot", poolId, marked: false } as const;
    expect(offer).toMatchObject({ applies: true, timing: "action" });
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: true, use: { castLevel,
      targeting: { who: "creature", max: title === "Enhance Ability" ? 2 : 1 }, resolution: { kind: "buff", lasting: { concentration } } } });
    if (!("spell" in evidence) || !evidence.spell) throw new Error("Missing " + title);
    expect(evidence.spell.materialConsumed).toBe(consumed);
    const edited = { ...evidence, spell: { ...evidence.spell, materialConsumed: !consumed } };
    expect(bindPcUse(sheet, source, payment, edited)).toMatchObject({ ok: false, refusal: { code: "edited" } });
    const build = rider ? { ...sheet.build, features: [...sheet.build.features, feature("rider", rider, "")] } : sheet.build;
    expect(bindPcUse({ ...sheet, build }, source, payment, evidence))
      .toMatchObject(rider ? { ok: false, refusal: { code: "modified" } } : { ok: true });
  });

  test.each([["Sorcerer", "cha"], ["Wizard", "int"]])("a %s uses the exact False Life grant even for an already marked slot", async (name, ability) => {
    const { sheet, source, evidence, spell } = await classSpellChoice("False Life", name, ability, 6, 1);
    if (!("spell" in evidence) || !evidence.spell) throw new Error("Missing False Life");
    const payment = { kind: "slot", poolId: "slot:3", marked: true } as const;
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({
      ok: true, use: { castLevel: 3, targeting: { who: "self" }, resolution: { kind: "tempHp", roll: { text: "2d4+14", min: 16, max: 22 } } },
    });
    const edited = { ...evidence, spell: { ...evidence.spell, materialConsumed: true } };
    expect(bindPcUse(sheet, source, payment, edited)).toMatchObject({ ok: false, refusal: { code: "edited" } });
    const extra = { ...spell, sourceId: "lineage" as PcSpellSourceId, atWill: true };
    const mixed = { ...sheet, calculated: { ...sheet.calculated, spells: [spell, extra] } };
    expect(pcUseOffer(mixed, source, { from: "sheet" })).toMatchObject({ code: "ambiguous" });
    for (const rider of ["Necromancy Adept", "Undead Vitality", "Wild Magic Surge", "Fiendish Vigor"]) {
      const build = { ...sheet.build, features: [...sheet.build.features, feature("rider", rider, "")] };
      expect(bindPcUse({ ...sheet, build }, source, payment, evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
    }
  });

  test.each([
    ["Wizard", "int", 6], ["Cleric", "wis", 8], ["Bard", "cha", 8], ["Sorcerer", "cha", 6],
  ] as const)("a %s can upcast Blindness/Deafness from a class level choice", async (name, ability, hitDie) => {
    const { sheet, spell, source, offer, evidence } = await classSpellChoice("Blindness/Deafness", name, ability, hitDie);
    expect(offer).toMatchObject({ applies: true });
    for (const castLevel of [2, 3]) {
      const payment = { kind: "slot", poolId: `slot:${castLevel}`, marked: false } as const;
      expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({
        ok: true, use: { castLevel, targeting: { max: castLevel - 1 }, resolution: { kind: "save", ability: "con", dc: spell.dc } },
      });
    }
  });

  test.each([
    ["Bard", "cha", 8], ["Cleric", "wis", 8], ["Druid", "wis", 8], ["Paladin", "cha", 10], ["Ranger", "wis", 10],
  ] as const)("a %s can use Lesser Restoration on one creature even with a higher slot", async (name, ability, hitDie) => {
    const { sheet, source, offer, evidence } = await classSpellChoice("Lesser Restoration", name, ability, hitDie);
    const definition = { key: "xphb/lesser-restoration" };
    expect(offer).toMatchObject({ applies: true, definition, payments: [2, 3].map(castLevel => ({
      castLevel, available: true, payment: { kind: "slot", poolId: `slot:${castLevel}` },
    })) });
    for (const castLevel of [2, 3]) {
      const payment = { kind: "slot", poolId: `slot:${castLevel}`, marked: false } as const;
      const bound = bindPcUse(sheet, source, payment, evidence);
      expect(bound).toMatchObject({
        ok: true, use: { definition, castLevel, timing: "bonus action", targeting: { who: "creature", max: 1, facts: ["touch"] } },
      });
      if (!bound.ok) throw new Error(bound.refusal.message);
      for (const field of ["roll", "damage", "dc", "bonus"]) expect(bound.use.resolution).not.toHaveProperty(field);
    }
  });

  test("a Wizard prepares imported damage spells and spends higher slots from the class list", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["wizard", "XPHB"]), throughLevel: 13 });
    const wizard = await app.option("class", "Wizard");
    const cases = [
      { name: "Blight", level: 4, key: "xphb/blight", damageType: "necrotic", roll: "9d8" },
      { name: "Cone of Cold", level: 5, key: "xphb/cone-of-cold", damageType: "cold", roll: "9d8" },
      { name: "Circle of Death", level: 6, key: "xphb/circle-of-death", damageType: "necrotic", roll: "10d8" },
    ];
    const id = await spells(...cases.map(entry => entry.name));
    const { build, acquire } = app.levelTo(await app.read(), wizard, 13);
    build.classes[0].origin = pcBuildOrigin(wizard);
    build.classes[0].hitDie = 6;
    const sourceId = "class-list" as PcSpellSourceId;
    const rows = cases.map(({ name, level }) => ({ id: `pick-${level}` as PcSpellId, spellId: id(name), name, level,
      availability: "preparable" as const, inSpellbook: true }));
    build.spellSources.push({ id: sourceId, classId: ID, origin: pcCatalogOrigin(wizard), spells: rows });
    let sheet = await app.saved(acquire, { build: { ...build, levels: build.levels.map(entry => ({ ...entry,
      spells: rows.filter(row => entry.level === row.level * 2 - 1).map(row => row.spellId) })) } });
    const marks = pcSpellMarks(sheet.build.classes[0].origin);
    for (const [index, row] of rows.entries()) {
      const { key, damageType, roll } = cases[index];
      expect(marks.find(mark => mark.id === row.id)).toMatchObject({ line: "level", classLevel: true, level: row.level * 2 - 1 });
      const target = { sourceId, spellId: row.id };
      if (!sheet.calculated.spells.find(spell => spell.id === row.id)!.prepared) {
        await app.command({ kind: "setPrepared", ...target, prepared: true, expected: sheet.revisions }).expect(200);
        sheet = await app.read();
      }
      const spell = sheet.calculated.spells.find(spell => spell.id === row.id)!;
      expect(spell).toMatchObject({ sourceId, spellId: row.spellId, source: "XPHB", eligible: true, prepared: true,
        ability: "int", magic: { school: damageType === "cold" ? "evocation" : "necromancy", damage: [damageType] } });
      const { source, offer, evidence } = await binding(app, sheet, row.name, sourceId);
      if (!("spell" in evidence) || !evidence.spell) throw new Error("Expected an imported spell");
      expect(spellCopyText(spell)).toBe(spellRecordText(evidence.spell));
      const castLevel = row.level + 1;
      const pool = sheet.calculated.pools.find(pool => pool.id === `slot:${castLevel}`)!;
      expect(pool.slotLevel).toBe(castLevel);
      const payment = { kind: "slot", poolId: pool.id, marked: false } as const;
      expect(offer).toMatchObject({ applies: true, definition: { key } });
      expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({
        ok: true, use: { castLevel, resolution: { kind: "save", ability: "con", dc: spell.dc,
          damage: { damageType, roll: { text: roll } } } },
      });
      const other = { ...spell, sourceId: "another-grant" as PcSpellSourceId };
      const mixed = { ...sheet, calculated: { ...sheet.calculated, spells: [...sheet.calculated.spells, other] } };
      expect(pcUseOffer(mixed, source, { from: "sheet" })).toMatchObject({ code: "ambiguous" });
      expect(bindPcUse(mixed, source, payment, evidence)).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
      const cast = { kind: "cast", ...target, expected: sheet.revisions };
      await app.command({ ...cast, payment: { kind: "slot", poolId: `slot:${row.level - 1}` } }).expect(409);
      await app.command({ ...cast, payment: { kind: "slot", poolId: pool.id } }).expect(200);
      sheet = await app.read();
      expect(sheet.calculated.pools.find(entry => entry.id === pool.id)!.current).toBe(pool.current - 1);
    }

    // A prior slot mark at zero still checks components and class riders.
    const payment = { kind: "slot", poolId: "slot:7", marked: true } as const;
    const circle = await binding(app, sheet, "Circle of Death", sourceId);
    const { source, evidence } = circle;
    if (!("spell" in evidence) || !evidence.spell) throw new Error("Expected the imported Circle of Death");
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: true });
    for (const edit of [{ materialCostCp: 100 }, { materialConsumed: true }]) {
      expect(bindPcUse(sheet, source, payment, { ...evidence, spell: { ...evidence.spell, ...edit } })).toMatchObject({
        ok: false, refusal: { code: "edited" },
      });
    }
    const copies = sheet.calculated.spells.map(spell => spell.id === source.spellId
      ? { ...spell, details: { ...spell.details!, materialCost: "worth 1 GP" } } : spell);
    expect(pcUseOffer({ ...sheet, calculated: { ...sheet.calculated, spells: copies } }, source, { from: "sheet" }))
      .toMatchObject({ code: "edited" });

    const cone = await binding(app, sheet, "Cone of Cold", sourceId);
    const features = [...sheet.build.features, { id: "sculpt" as PcFeatureId, name: "Safe targets",
      source: { name: "Sculpt Spells", book: "XPHB" }, category: "subclass" as const, choices: [], paragraphs: [] }];
    const sculptor = { ...sheet, build: { ...sheet.build, features } };
    expect(bindPcUse(sculptor, cone.source, payment, cone.evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
  });

  test("a Warlock's imported Circle of Death uses Mystic Arcanum without offering a slot cast", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["warlock", "XPHB"]), throughLevel: 11 });
    const warlock = await app.option("class", "Warlock");
    const name = "Circle of Death";
    const id = await spells(name);
    const { build, acquire } = app.levelTo(await app.read(), warlock, 11);
    build.classes[0].origin = pcBuildOrigin(warlock);
    const sourceId = "pact" as PcSpellSourceId;
    const row = { id: "arcanum" as PcSpellId, spellId: id(name), name, level: 6, availability: "alwaysPrepared" as const, withSlot: false };
    build.spellSources.push({ id: sourceId, classId: ID, origin: pcCatalogOrigin(warlock), spells: [row] });
    const sheet = await app.saved(acquire, { build: { ...build, levels: build.levels.map(entry =>
      entry.level === 11 ? { ...entry, spells: [row.spellId] } : entry) } });
    const spell = sheet.calculated.spells.find(spell => spell.id === row.id)!;
    expect(pcSpellMarks(sheet.build.classes[0].origin).find(mark => mark.id === row.id)).toMatchObject({
      line: "fixed", classLevel: true, level: 11,
    });
    expect(spell).toMatchObject({ withSlot: false, prepared: true, eligible: true, freeUsePoolId: expect.any(String) });
    const { source, offer, evidence } = await binding(app, sheet, name, sourceId);
    expect(offer).not.toHaveProperty("applies", true);
    expect(bindPcUse(sheet, source, { kind: "slot", poolId: `pact:${ID}`, marked: false }, evidence)).toMatchObject({ ok: false });
    await app.command({ kind: "cast", sourceId, spellId: row.id, expected: sheet.revisions,
      payment: { kind: "freeUse", poolId: spell.freeUsePoolId! } }).expect(200);
  });

  async function ordinary(name: "Wizard" | "Cleric" | "Druid" | "Sorcerer" | "Warlock" | "Bard", cantrip: string) {
    const app = await pinnedWorld({ classFile: pinnedClasses([name.toLowerCase(), "XPHB"]), throughLevel: 1 });
    const klass = await app.option("class", name);
    const id = await spells(...(name === "Cleric" ? [cantrip, "Guiding Bolt"] : [cantrip]));
    const { build, acquire } = app.levelTo(await app.read(), klass, 1);
    build.classes[0].origin = pcBuildOrigin(klass);
    build.classes[0].hitDie = name === "Wizard" || name === "Sorcerer" ? 6 : 8;
    const sourceId = "class-list" as PcSpellSourceId;
    const rows = [{ id: "known" as PcSpellId, spellId: id(cantrip), name: cantrip, level: 0, availability: "learned" as const },
      ...(name === "Cleric" ? [{ id: "bolt" as PcSpellId, spellId: id("Guiding Bolt"), name: "Guiding Bolt", level: 1, availability: "preparable" as const }] : [])];
    build.spellSources.push({ id: sourceId, classId: ID, origin: pcCatalogOrigin(klass), spells: rows });
    const sheet = await app.saved(acquire, { build: { ...build, levels: [{ level: 1, classId: ID, spells: rows.map(row => row.spellId) }] } });
    const marks = pcSpellMarks(sheet.build.classes[0].origin);
    for (const row of rows) {
      expect(marks.find(mark => mark.id === row.id)).toMatchObject({ line: "level", classLevel: true, level: 1 });
      expect(sheet.calculated.spells.find(spell => spell.id === row.id)).toMatchObject({
        ...row, sourceId, source: "XPHB", eligible: true, ability: name === "Wizard" ? "int" : name === "Cleric" || name === "Druid" ? "wis" : "cha",
      });
    }
    await app.command({ kind: "cast", sourceId, spellId: rows[0].id, expected: sheet.revisions, payment: { kind: "atWill" } }).expect(200);
    return { app, sourceId, cantrip: sheet.calculated.spells.find(spell => spell.id === rows[0].id)! };
  }

  test.each(["Bard", "Warlock", "Wizard", "Sorcerer"] as const)("a %s can ward only themselves with an ordinary Blade Ward choice", async name => {
    const { app, cantrip } = await ordinary(name, "Blade Ward");
    const sheet = await app.read();
    const { source, evidence, offer } = await binding(app, sheet, cantrip.name);
    const cast = () => bindPcUse(sheet, source, { kind: "none" }, evidence);
    expect(offer).toMatchObject({ applies: true, payments: [] });
    expect(cast()).toMatchObject({ ok: true, use: { castLevel: 0, targeting: { who: "self", max: 1 },
      resolution: { kind: "buff", lasting: { concentration: true } } } });
    sheet.calculated.spells.push({ ...cantrip, source: "PHB", id: "legacy" as PcSpellId });
    expect(cast()).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
    sheet.calculated.spells.pop();
    sheet.build.spellSources.find(row => row.id === source.sourceId)!.featureId = "gift" as PcFeatureId;
    expect(cast()).toMatchObject({ ok: false, refusal: { code: "modified" } });
  });

  test.each([["Cleric", "Guidance"], ["Druid", "Resistance"]] as const)("a %s can use %s at will from the level-one choice", async (name, title) => {
    const { app, cantrip } = await ordinary(name, title);
    const sheet = await app.read();
    const { source, evidence, offer } = await binding(app, sheet, cantrip.name);
    expect(offer).toMatchObject({ applies: true, payments: [] });
    expect(bindPcUse(sheet, source, { kind: "none" }, evidence)).toMatchObject({ ok: true, use: { castLevel: 0,
      targeting: { who: "creature", max: 1 }, resolution: { kind: "buff", lasting: { concentration: true } } } });
  });

  test("a Wizard casts Shocking Grasp at will from the level-one choice", async () => {
    const { app, cantrip } = await ordinary("Wizard", "Shocking Grasp");
    expect(await use(app, await app.read(), "Shocking Grasp")).toMatchObject({
      kind: "attack", melee: true, damage: [{ roll: { text: "1d8" }, critical: { text: "2d8" } }],
    });
    expect(cantrip.magic).toMatchObject({ attack: true, damage: ["lightning"] });
  });

  test.each(["Druid", "Cleric"] as const)("a %s can stabilize at will only from an unmodified class choice", async name => {
    const { app, cantrip } = await ordinary(name, "Spare the Dying");
    const sheet = await app.read();
    const { source, evidence } = await binding(app, sheet, cantrip.name);
    const payment = { kind: "none" } as const;
    for (const [tier, range] of [[1, 15], [2, 30], [3, 60], [4, 120]]) {
      sheet.calculated.cantripMultiplier = tier;
      expect(await use(app, sheet, cantrip.name)).toEqual({ kind: "stabilize", range });
    }
    const manual = () => {
      expect(pcUseOffer(sheet, source, { from: "sheet" })).toHaveProperty("code");
      expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: false });
    };
    sheet.calculated.spells.push({ ...cantrip, source: "PHB", id: "legacy" as PcSpellId });
    manual();
    sheet.calculated.spells.pop();
    sheet.build.classes[0].subclass = { name: "Grave Domain", book: "XGE" };
    manual();
    delete sheet.build.classes[0].subclass;
    sheet.build.classes[0].origin.book = "PHB";
    manual();
  });

  test("a Cleric casts Spare the Dying at will but must prepare Guiding Bolt and pay a slot", async () => {
    const { app, sourceId } = await ordinary("Cleric", "Spare the Dying");
    const target = { sourceId, spellId: "bolt" };
    const before = await app.read();
    const cast = { kind: "cast", ...target, payment: { kind: "slot", poolId: "slot:1" } };
    await app.command({ ...cast, expected: before.revisions }).expect(409);
    await app.command({ kind: "setPrepared", ...target, prepared: true, expected: before.revisions }).expect(200);
    const prepared = await app.read();
    const { source, evidence, offer } = await binding(app, prepared, "Guiding Bolt");
    expect(offer).toMatchObject({ applies: true });
    const payment = { kind: "slot", poolId: "slot:1", marked: false } as const;
    expect(bindPcUse(before, source, { ...payment, marked: true }, evidence)).toMatchObject({ ok: false });
    expect(bindPcUse(prepared, source, payment, evidence)).toMatchObject({
      ok: true, use: { resolution: { kind: "attack", damage: [{ roll: { text: "4d6" }, critical: { text: "8d6" } }] } },
    });
    await app.command({ ...cast, expected: prepared.revisions }).expect(200);
    const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === "slot:1")!.current;
    expect(left(await app.read())).toBe(left(before) - 1);
  });

  async function subclass(name: "Druid" | "Cleric", key: string, title: string, spellName: string, ...others: string[]) {
    const app = await pinnedWorld({ classFile: pinnedClasses([name.toLowerCase(), "XPHB", key]), throughLevel: 3 });
    const klass = await app.option("class", name);
    const sub = await app.option("subclass", title);
    const id = await spells(spellName, ...others);
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 3);
    build.classes[0].origin = pcBuildOrigin(klass);
    build.classes[0].subclass = pcBuildOrigin(sub);
    const sheet = await app.saved([...acquire, app.asks({ ...start, build }, sub)], { build });
    const spell = sheet.calculated.spells.find(row => row.spellId === id(spellName))!;
    expect(pcSpellMarks(sheet.build.classes[0].subclass)).toContainEqual(expect.objectContaining({ id: spell.id, level: 3 }));
    expect(sheet.build.spellSources.find(row => row.id === spell.sourceId)?.classId).toBe(ID);
    expect(spell).toMatchObject({ ability: "wis", prepared: true, eligible: true, source: "XPHB" });
    return { app, sheet, spell };
  }

  test("Star Map lets the same Guiding Bolt spend either its free use or a higher slot independently", async () => {
    const { app, sheet, spell } = await subclass("Druid", "Stars|XPHB", "Circle of the Stars", "Guiding Bolt", "Guidance");
    expect(spell).toMatchObject({ druidGrant: "circle", binding: { kind: "limited" }, rights: { withSlot: true } });
    const { source, evidence, offer } = await binding(app, sheet, "Guiding Bolt");
    expect(offer).toMatchObject({ applies: true, coverage: { byHand: expect.arrayContaining([expect.stringMatching(/Star Map/)]) } });
    const payment = { kind: "slot", poolId: "slot:2", marked: false } as const;
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({
      ok: true, use: { sheet: { command: { payment: { kind: "slot", poolId: "slot:2" } } }, resolution: { damage: [{ roll: { text: "5d6" } }] } },
    });
    const poolId = spell.rights!.poolId!;
    const balances = (current: PcSheet) => [poolId, "slot:2"].map(id => current.calculated.pools.find(pool => pool.id === id)!.current);
    const cast = { kind: "cast", sourceId: spell.sourceId, spellId: spell.id };
    const [free, slots] = balances(sheet);
    await app.command({ ...cast, expected: sheet.revisions, payment: { kind: "freeUse", poolId } }).expect(200);
    const paid = await app.read();
    expect(balances(paid)).toEqual([free - 1, slots]);
    await app.command({ ...cast, expected: paid.revisions, payment: { kind: "slot", poolId: "slot:2" } }).expect(200);
    const spent = await app.read();
    expect(balances(spent)).toEqual([free - 1, slots - 1]);
    await app.command({ kind: "druid", expected: spent.revisions, action: { kind: "starMap", form: 5, held: false } }).expect(200);
    expect(bindPcUse(await app.read(), source, { ...payment, marked: true }, evidence)).toMatchObject({ ok: false });
  });

  test("Grave Domain grants the XPHB Spare the Dying on the Cleric source with ordinary action timing in the spell record", async () => {
    const { app, sheet, spell } = await subclass("Cleric", "Grave|RHW", "Grave Domain", "Spare the Dying",
      "Detect Evil and Good", "False Life", "Gentle Repose", "Ray of Enfeeblement");
    expect(sheet.build.classes[0].subclass).toMatchObject({ name: "Grave Domain", book: "RHW" });
    expect(spell.details?.castingTime).toBe("1 action");
    const { source, evidence, offer } = await binding(app, sheet, spell.name);
    expect(offer).toMatchObject({ code: "modified" });
    expect(bindPcUse(sheet, source, { kind: "none" }, evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
    await app.command({ kind: "cast", sourceId: spell.sourceId, spellId: spell.id, expected: sheet.revisions, payment: { kind: "atWill" } }).expect(200);
  });
});
