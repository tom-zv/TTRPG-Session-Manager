import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcBuild, PcBuildOrigin, PcClassId, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ItemListResult } from "shared/domain/dnd5e/item.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { hasRenownClass, warcraftSetting } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const names = ["Ranger", "Hunter", "Demon Hunter"];
const pairs = names.flatMap(first => names.filter(name => name !== first).map(next => [first, next]));
const refusal = "Continue the existing Ranger instead of adding a second printing.";
const second = "second" as PcClassId;
const add = (build: PcBuild, origin: PcBuildOrigin, id = second): PcBuild => ({
  ...build, classes: [...build.classes, { id, level: 1, hitDie: 10, origin }],
  levels: [...build.levels ?? [], { level: (build.levels?.length ?? 0) + 1, classId: id, spells: [] }],
});
const take = (option: PcCatalogOptionDetail, choice: PcStartingPackage["choice"] = "equipment"): PcStartingPackage =>
  ({ optionId: option.id, revision: option.revision ?? 0, choice, answers: [] });
const mastery = picks("weapon-mastery-1", ["weapon:longbow", "Longbow"], ["weapon:scimitar", "Scimitar"]);

type RecordName = { name: string; source: string };
const records = (file: string) => JSON.parse(readFileSync(join(pinnedData, file + ".json"), "utf8")) as Record<string, RecordName[]>;
const revised = (row: RecordName) => row.source === "XPHB";
const kit = ["Studded Leather Armor", "Scimitar", "Shortsword", "Longbow", "Arrow", "Quiver", "Sprig of Mistletoe", "Explorer's Pack"];
const soldierKit = ["Spear", "Shortbow", "Arrow", "Dice Set", "Healer's Kit", "Quiver", "Traveler's Clothes"];

async function world(gear = false) {
  const base = records("items-base");
  const items = gear ? records("items").item.filter(revised) : [];
  const app = await pinnedWorld({
    classFile: pinnedClasses(["ranger", "XPHB"], ["hunter", "WoW"], ["demonhunter", "WoW", "Demon Hunter|WoW"]),
    throughLevel: 2, baseItems: [...base.baseitem, ...items.filter(row => row.name === "Dice Set")],
    backgrounds: gear ? records("backgrounds").background.filter(row => revised(row) && ["Soldier", "Guard"].includes(row.name)) : [],
  });
  const options = await app.previewOptions();
  const klass = (name: string) => options.find(row => row.kind === "class" && row.name === name)!;
  const direct = pcBuildOrigin(options.find(row => row.kind === "subclass" && row.name === "Demon Hunter")!);
  const start = async (option: PcCatalogOptionDetail, level = 1) => {
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, option, level);
    if (option.name === "Demon Hunter" && level === 1) build.classes[0].subclass = direct;
    const acquire = [app.asks({ build, entity: sheet.entity }, option, [mastery])];
    await app.save({ expectedRevision: sheet.revisions.build, build, acquire,
      ...(option.name === "Demon Hunter" && level === 1 && !sheet.play.grantedLevel && { earlyDemonHunter: true }) }).expect(200);
    return app.read();
  };
  const soldier = async () => {
    const option = await app.option("background", "Soldier");
    const blank = await app.read();
    const build = { ...blank.build, background: pcBuildOrigin(option) };
    const dice = picks("tool-1-anyGamingSet", ["tool:dice-set", "Dice Set"]);
    await app.saved([app.asks({ ...blank, build }, option, [dice])], { build });
    return option;
  };
  const importItems = async () => {
    const used = (row: RecordName) => revised(row) && [...kit, ...soldierKit, "Arrows (20)"].includes(row.name);
    const plan = buildItemImportPlan({
      base: { ...base, baseitem: base.baseitem.filter(used) }, items: { item: items.filter(used) }, variants: { magicvariant: [] },
    });
    expect(plan.failures).toEqual([]);
    expect((await import5eToolsItems(plan, { revision: "pinned" })).failed).toBe(0);
    const response = await asToken(app.http.get("/api/dnd5e/items?specifics=true&limit=100"), app.gm.token).expect(200);
    const catalog = (response.body as ItemListResult).items;
    return (name: string) => ({ name, quantity: name === "Arrow" ? 20 : 1, itemId: catalog.find(item => item.name === name)!.id });
  };
  return { ...app, options, klass, direct, start, soldier, importItems };
}

function acquire(build: PcBuild, entity: PcSheet["entity"], option: PcCatalogOptionDetail, classId = second, selections?: PcFeatureChoice[]) {
  const { lines } = resolveAcquirePlan(option, { build, entity, classId, characterLevel: build.levels!.length, selections });
  const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== "choice").map(line => line.key);
  return { optionId: option.id, classId, classLevel: 1, keys, selections };
}

describe.skipIf(!existsSync(pinnedData))("Ranger, Hunter and Demon Hunter", () => {
  test.each(pairs)("%s cannot add %s before or after losing its link", async (first, next) => {
    const app = await world();
    const held = app.klass(first);
    const incoming = app.klass(next);
    const spellId = await app.createSpell("Hunter's Mark", false, 1, false, "XPHB", ["Ranger"]);
    const one = await app.start(held);
    expect(one.build.classes[0]).toMatchObject({ hitDie: 10, origin: { choices: [mastery] } });
    expect(one.build.saves).toMatchObject({ str: { rank: "proficient" }, dex: { rank: "proficient" } });
    expect(one.build.spellSources[0].spells).toMatchObject([{ spellId }]);
    await app.command({ kind: "grantLevel", level: 3, expected: { play: one.revisions.play } }, app.gm.token).expect(200);
    const poolId = one.build.pools.find(pool => pool.label === "Favored Enemy")!.id;
    await app.command({ kind: "spendPool", poolId, amount: 1, expected: (await app.read()).revisions }).expect(200);
    await app.replaceInventory([{ name: "Field notes", quantity: 1 }]);
    const initial = await app.read();
    expect(initial.play.spent[poolId]).toBe(1);
    const build = add(initial.build, { ...pcBuildOrigin(incoming), name: "Other" });
    expect(await app.refused([acquire(build, initial.entity, incoming)], { build })).toContain(refusal);
    expect(await app.read()).toEqual(initial);
    await app.hide(held.id);
    const hidden = await app.read();
    expect(hidden.build.classes[0].origin.catalogId).toBeUndefined();
    expect(hidden.build.classes[0].origin.applied).toContain("effect.ranger=" + first);
    expect(warcraftSetting(hidden.build)).toBe(first !== "Ranger");
    expect(hasRenownClass(hidden.build)).toBe(false);
    const blocked = await app.save({ expectedRevision: hidden.revisions.build,
      build: add(hidden.build, pcBuildOrigin(incoming)) }, app.owner.token).expect(400);
    expect(blocked.body.details).toContainEqual(expect.objectContaining({ message: refusal }));
    expect(await app.read()).toEqual(hidden);
    await app.hide(held.id, false);
    const continued = await app.start(held, 2);
    expect(continued.build.classes.map(row => [row.origin.catalogId, row.level])).toEqual([[held.id, 2]]);
    expect(continued.play.spent[poolId]).toBe(1);
    await app.command({ kind: "startingGear", expected: continued.revisions, choices: { firstClass: take(held) } }).expect(409);
  });

  test("two new official classes cannot enter in one save", async () => {
    const app = await world();
    const blank = await app.read();
    const first = add({ ...blank.build, startingClassId: ID }, pcBuildOrigin(app.klass("Hunter")), ID);
    const build = add(first, pcBuildOrigin(app.klass("Demon Hunter")));
    expect(await app.refused([], { build })).toContain(refusal);
    expect(await app.read()).toEqual(blank);
  });

  test.each(names)("%s adds linked equipment to Soldier once, even across Undo and a new Origin", async name => {
    const app = await world(true);
    const item = await app.importItems();
    const soldier = await app.soldier();
    const first = app.klass(name);
    await app.command({ kind: "grantLevel", level: 3, expected: { play: (await app.read()).revisions.play } }, app.gm.token).expect(200);
    const initial = await app.start(first);
    const casting = initial.build.features.find(row => row.name === "Spellcasting");
    expect(casting?.paragraphs.join(" ")).toMatch(name === "Demon Hunter" ? /arcane focus/i : /druidic focus/i);
    expect(initial.inventory.items).toEqual([]);
    expect(initial.play.startingGear).toBeUndefined();
    await app.command({ kind: "startingGear", expected: initial.revisions, choices: { background: take(soldier) } }).expect(200);
    const before = await app.read();
    expect(before.inventory.items).toMatchObject(soldierKit.map(item));
    expect(before.play.coins.gp).toBe(14);
    expect(before.play.startingGear).toEqual({ background: "equipment" });
    const claim = { kind: "startingGear", expected: before.revisions, choices: { firstClass: take(first) } };
    await app.command(claim).expect(200);
    const gained = await app.read();
    expect(gained.inventory.items).toMatchObject([...before.inventory.items, ...kit.map(item)]);
    expect(gained.play.coins.gp).toBe(21);
    expect(gained.play.startingGear).toEqual({ background: "equipment", firstClass: "equipment" });
    await app.command(claim).expect(409);
    await app.command({ ...claim, expected: gained.revisions }).expect(409);
    await app.command({ kind: "startingGear", expected: gained.revisions, choices: { trinket: { manual: true } } }).expect(200);
    await app.undo(1, app.options);
    const guard = await app.option("background", "Guard");
    await app.change({ kind: "background", to: pcBuildOrigin(guard) }, app.options);
    const other = app.klass(name === "Ranger" ? "Hunter" : "Ranger");
    const changed = await app.start(other);
    expect(changed.play.startingGear).toEqual({ ...gained.play.startingGear, trinket: "manual" });
    await app.command({ kind: "startingGear", expected: changed.revisions, choices: { firstClass: take(other, "gold") } }).expect(409);
    await app.command({ kind: "startingGear", expected: changed.revisions, choices: { background: take(guard, "gold") } }).expect(409);
    const final = await app.read();
    expect(final.inventory).toEqual(gained.inventory);
    expect(final.play.coins.gp).toBe(21);
  });

  test.each(names.flatMap(name => (["gold", "manual"] as const).map(choice => ({ name, choice }))))(
    "$name records $choice independently of the Soldier and trinket receipts", async ({ name, choice }) => {
      const app = await world(true);
      const soldier = await app.soldier();
      const first = app.klass(name);
      const initial = await app.start(first);
      await app.command({ kind: "startingGear", expected: initial.revisions, choices: { firstClass: take(first, choice) } }).expect(200);
      const classOnly = await app.read();
      expect(classOnly.play.startingGear).toEqual({ firstClass: choice });
      expect(classOnly.play.coins.gp).toBe(choice === "gold" ? 150 : 0);
      expect(classOnly.inventory).toEqual(initial.inventory);
      await app.command({ kind: "startingGear", expected: classOnly.revisions,
        choices: { background: take(soldier), trinket: { manual: true } } }).expect(200);
      const gained = await app.read();
      expect(gained.inventory.items.map(row => row.name)).toEqual(soldierKit);
      expect(gained.play.coins.gp).toBe(choice === "gold" ? 164 : 14);
      expect(gained.play.startingGear).toEqual({ firstClass: choice, background: "equipment", trinket: "manual" });
      await app.command({ kind: "startingGear", expected: gained.revisions, choices: { firstClass: take(first) } }).expect(409);
      expect(await app.read()).toEqual(gained);
    });

  test("a typed namesake cannot claim a printing by supplying its mark, or change a linked one's identity", async () => {
    const app = await world();
    const blank = await app.read();
    const forged = ["effect.ranger=Demon Hunter", "effect.warcraft=azerothClass"];
    const build = add({ ...blank.build, startingClassId: ID }, { name: "Demon Hunter", applied: forged }, ID);
    const custom = await app.saved([], { build });
    expect(custom.build.classes[0].origin.applied).toBeUndefined();
    const hunter = app.klass("Hunter");
    await app.command({ kind: "startingGear", expected: custom.revisions, choices: { firstClass: take(hunter) } }).expect(409);
    const both = await app.saved([], { build: add(custom.build, { ...pcBuildOrigin(hunter), name: "Other", applied: forged }) });
    expect(both.build.classes[1].origin.applied).toContain("effect.ranger=Hunter");
    expect(both.build.classes[1].origin.applied).not.toContain("effect.ranger=Demon Hunter");
  });

  test("a homebrew Hunter with copied gear keeps its own class and cannot claim the kit", async () => {
    const app = await world();
    const printed = app.klass("Hunter");
    const copy = await app.create({ kind: "class", name: "Hunter", source: "WoW", edition: "2024", description: "Local class.",
      metadata: { equipmentSuggestions: printed.metadata.equipmentSuggestions } });
    const blank = await app.read();
    const custom = await app.saved([], { build: add({ ...blank.build, startingClassId: ID }, pcBuildOrigin(copy), ID) });
    await app.command({ kind: "startingGear", expected: custom.revisions, choices: { firstClass: take(copy) } }).expect(409);
    const both = await app.saved([], { build: add(custom.build, pcBuildOrigin(printed)) });
    expect(both.build.classes.map(row => row.origin.catalogId)).toEqual([copy.id, printed.id]);
  });

  test("a 2014 Ranger stays separate and cannot claim the revised equipment", async () => {
    const app = await world();
    await app.load({ classFile: pinnedClasses(["ranger", "PHB"]), throughLevel: 1 });
    const legacy = (await app.previewOptions()).find(row => row.kind === "class" && row.source === "PHB")!;
    const blank = await app.read();
    const old = await app.saved([], { build: add({ ...blank.build, startingClassId: ID }, pcBuildOrigin(legacy), ID) });
    await app.command({ kind: "startingGear", expected: old.revisions, choices: { firstClass: take(legacy) } }).expect(409);
    const both = await app.saved([], { build: add(old.build, pcBuildOrigin(app.klass("Ranger"))) });
    expect(both.build.classes.map(entry => entry.origin.catalogId)).toEqual([legacy.id, app.klass("Ranger").id]);
  });

  test.each(names)("a Wizard taking %s gains one skill, two masteries and only the later training", async name => {
    const app = await world();
    await app.load({ classFile: pinnedClasses(["wizard", "XPHB"]), throughLevel: 1 });
    const wizard = await app.option("class", "Wizard");
    const blank = await app.read();
    const level = app.levelTo(blank, wizard, 1);
    const first = await app.saved(level.acquire, { build: level.build, entity: { abilityScores: { ...blank.entity.abilityScores, int: 16 } } });
    const next = app.klass(name);
    const build = add(first.build, pcBuildOrigin(next));
    const choices = pcAcquireChoices(next, { build, classId: second, characterLevel: 2 });
    expect(choices.filter(choice => choice.kind === "skill")).toMatchObject([{ count: 1 }]);
    expect(choices.find(choice => choice.key === mastery.key)).toMatchObject({ count: 2 });
    const skill = picks("multiclass-skill-1", ["survival", "Survival"]);
    const request = acquire(build, first.entity, next, second, [skill, mastery]);
    if (name === "Demon Hunter") build.classes[1].subclass = app.direct;
    await app.save({ expectedRevision: first.revisions.build, build, acquire: [request],
      ...(name === "Demon Hunter" && { earlyDemonHunter: true }) }).expect(200);
    const sheet = await app.read();
    expect(sheet.build.classes[1]).toMatchObject({ hitDie: 10, origin: { choices: expect.arrayContaining([expect.objectContaining(skill), mastery]) } });
    expect(sheet.build.saves).toEqual(first.build.saves);
    expect(sheet.build.skills).toMatchObject({ survival: { rank: "proficient" } });
    expect([...sheet.build.training.armor].sort()).toEqual(["Light", "Medium", "Shield"]);
    expect(sheet.build.training.weapons).toEqual([...first.build.training.weapons, "Martial"]);
    expect(sheet.calculated.effectiveCasterLevel).toBe(2);
    const limits = sheet.build.spellSources.map(source => [
      source.classId, sheet.calculated.spellPreparation.find(row => row.sourceId === source.id)?.limit,
    ]);
    expect(limits).toEqual([[ID, 4], [second, 2]]);
    await app.command({ kind: "startingGear", expected: sheet.revisions, choices: { firstClass: take(next) } }).expect(409);
    expect((await app.read()).play.startingGear).toBeUndefined();
  });

  test.each([true, false])("Paladin and Ranger round their levels separately (Ranger first: %s)", async rangerFirst => {
    const app = await world();
    await app.load({ classFile: pinnedClasses(["paladin", "XPHB"]), throughLevel: 1 });
    const ranger = app.klass("Ranger");
    const paladin = await app.option("class", "Paladin");
    const [first, next] = rangerFirst ? [ranger, paladin] : [paladin, ranger];
    const blank = await app.read();
    const level = app.levelTo(blank, first, 1);
    const one = await app.saved(level.acquire, { build: level.build, entity: { abilityScores: { ...blank.entity.abilityScores, str: 16, cha: 16 } } });
    const build = add(one.build, pcBuildOrigin(next));
    const both = await app.saved([acquire(build, one.entity, next)], { build });
    expect(both.build.saves).toEqual(one.build.saves);
    expect(both.calculated.effectiveCasterLevel).toBe(2);
    expect(both.calculated.spellPreparation.map(row => row.limit)).toEqual([2, 2]);
    expect((await app.undo(2, [...app.options, paladin])).build.classes).toEqual(one.build.classes);
  });

  test.each(pairs)(
    "an old %s and %s pair keeps its edits and separate awards through Update and Undo", async (first, last) => {
      const app = await world();
      const held = app.klass(first);
      const incoming = app.klass(last);
      const spellId = await app.createSpell("Hunter's Mark", false, 1, false, "XPHB", ["Ranger"]);
      const original = await app.start(held);
      const older = structuredClone(original.build);
      const origin = older.classes[0].origin;
      origin.applied = origin.applied?.filter(mark => !mark.startsWith("effect.ranger="));
      await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, older, original.revisions.build + 1));
      const pair = add(older, pcBuildOrigin(incoming));
      expect(await app.refused([], { build: pair })).toContain(refusal);

      // Before the printing check both links could be held. Ask the resolver for the second class's grants.
      await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, original.revisions.build + 2));
      const otherMastery = picks("weapon-mastery-1", ["weapon:shortsword", "Shortsword"], ["weapon:shortbow", "Shortbow"]);
      const both = await app.saved([acquire(pair, original.entity, incoming, second, [otherMastery])], { build: pair });
      const retained = both.build.features.find(row => row.classId === ID && row.name === "Favored Enemy")!;
      const spent = original.build.pools.find(row => row.label === "Favored Enemy")!.id;
      await app.command({ kind: "spendPool", poolId: spent, amount: 1, expected: both.revisions }).expect(200);
      const edited = await app.saved([], { build: { ...both.build, features: both.build.features.map(row =>
        row.id === retained.id ? { ...row, sourceParagraphs: row.paragraphs, paragraphs: ["My quarry"] } : row) } });
      expect((await app.unchanged()).after).toEqual(edited);
      const remaining = names.find(name => name !== first && name !== last)!;
      const third = add(edited.build, pcBuildOrigin(app.klass(remaining)), "third" as PcClassId);
      expect(await app.refused([], { build: third })).toContain(refusal);
      const owners = (sheet: PcSheet) => sheet.build.spellSources.map(row => ({ classId: row.classId, id: row.id, spells: row.spells }));
      expect(owners(edited)).toMatchObject([{ classId: ID, spells: [{ spellId }] }, { classId: second, spells: [{ spellId }] }]);
      for (const id of [ID, second]) {
        await app.command({ kind: "refreshOrigin", originRef: `class:${id}`, expected: { build: (await app.read()).revisions.build } }).expect(200);
      }
      const updated = await app.read();
      expect(owners(updated)).toEqual(owners(edited));
      expect(updated.build.classes.map(row => row.origin.choices)).toEqual([[mastery], [otherMastery]]);
      expect(updated.build.classes.map(row => row.origin.applied?.filter(mark => mark.startsWith("effect.ranger="))))
        .toEqual([["effect.ranger=" + first], ["effect.ranger=" + last]]);
      const single = await app.undo(2, app.options);
      expect(owners(single)).toEqual(owners(original));
      expect(single.build.classes.map(row => row.origin.catalogId)).toEqual([held.id]);
      expect(single.build.classes[0].origin.choices).toEqual([mastery]);
      expect(single.build.features.find(row => row.id === retained.id)?.paragraphs).toEqual(["My quarry"]);
      expect(single.build.pools).toEqual(original.build.pools);
      expect(single.play.spent[spent]).toBe(1);
      expect(await app.refused([], { build: add(single.build, pcBuildOrigin(incoming)) })).toContain(refusal);
    });
});
