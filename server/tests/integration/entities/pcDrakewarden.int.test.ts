import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcAcquireRequest, PcClassId, PcFeatureId, PcPoolDefinition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { removeEntity } from "../../fixtures/encounters.js";
import { savedDeath, wizardEncounter } from "../../support/wizardEncounter.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const CLIENT = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const pool = (sheet: PcSheet, name: string) => sheet.calculated.pools.find(row => row.label === name);

async function rangerWorld(defaultSources: boolean) {
  const choices = ["Drakewarden|FTD"];
  const classFile = pinnedClasses(["ranger", "PHB", ...choices], ["ranger", "XPHB", ...choices], ["hunter", "WoW"]);
  if (!defaultSources) return pinnedWorld({ classFile });
  // Keep the original rows for the converter's _copy resolution, then apply the normal import filter.
  const app = await pinnedWorld({});
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-ranger.json", data: classFile }], races: { race: [], subrace: [] },
    backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter());
  expect(plan.invalid).toEqual([]);
  const result = await import5eToolsPcCatalog(plan, { revision: "pinned", mode: "upsert", continueOnError: false });
  expect(result.failed).toEqual([]);
  return app;
}

async function world(owner = "Ranger", defaults = true) {
  const app = await rangerWorld(defaults);
  for (const book of defaults ? ["xphb"] : ["xphb", "phb"]) {
    const raw = parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-" + book + ".json"), "utf8")));
    await import5eToolsSpells(raw.filter(spell => spell.name === "Thaumaturgy"));
  }
  const options = await app.previewOptions();
  const klass = options.find(row => row.kind === "class" && row.name === owner && row.source !== "PHB")!;
  const master = options.find(row => row.kind === "subclass" && row.name === "Drakewarden" && row.parent?.source === "XPHB")!;
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[]; nodes: { id: string; option: { name: string } }[] };
  };
  await app.command({ kind: "grantLevel", level: 16, expected: (await app.read()).revisions }, app.gm.token).expect(200);
  const advance = async (to: number) => {
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, klass, to);
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    if (to >= 3) build.classes[0].subclass ??= pcBuildOrigin(master);
    if (!sheet.build.classes.length) build.classes[0].origin = pcBuildOrigin(klass);
    const preview = (choices: object) => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, changedAcquisitions(sheet.build, build),
      { ticks: {}, choices }, { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    const gift = preview({}).nodes.find(row => row.option.name === "Draconic Gift");
    const { requests: acquire } = preview(gift ? { [gift.id]: { "language-1": { picks: [{ key: "language:draconic", label: "Draconic" }], dirty: true } } } : {});
    const response = await app.save({ build: { ...build, levels }, acquire, expectedRevision: sheet.revisions.build }, app.owner.token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message));
    return app.read();
  };
  const run = async (body: object) => {
    const result = await app.command({ ...body, expected: (await app.read()).revisions });
    if (result.status !== 200) throw new Error(JSON.stringify(result.body.message));
    return app.read();
  };
  const act = (action: object) => run({ kind: "primalBeast", action });
  const refuse = async (action: object, status = 409) => {
    const before = await app.read();
    await app.command({ kind: "primalBeast", action, expected: before.revisions }).expect(status);
    expect(await app.read()).toEqual(before);
  };
  await advance(2);
  return { ...app, advance, options, run, act, refuse };
}

const summon = { type: "summonDrake", essence: "fire" };
const breath = { type: "breath", damage: "cold" };
const long = { kind: "rest", rest: { kind: "long", completed: true } };
const left = (sheet: PcSheet) => ["Drake Companion", "Drake's Breath", "Reflexive Resistance"].map(name => pool(sheet, name)?.current);
const slots = (sheet: PcSheet, level: number) => sheet.calculated.pools.find(row => row.id === "slot:" + level)?.current;

describe.skipIf(!existsSync(pinnedData))("Drakewarden on the player's sheet", () => {
  test.each([["Hunter", true], ["Hunter", false], ["Ranger", true], ["Ranger", false]] as const)(
    "%s on default sources %s takes the FTD awards and spends each counter once, including across a lost reply", async (owner, defaults) => {
      const app = await world(owner, defaults);
      await app.refuse(summon);
      const ready = await app.advance(3);
      expect(ready.build.training.languages).toContain("Draconic");
      expect(ready.calculated.spells).toContainEqual(expect.objectContaining({ name: "Thaumaturgy", source: "XPHB" }));
      expect(left(ready)).toEqual([1, undefined, undefined]);
      await app.refuse({ ...summon, poolId: "slot:1" });
      await app.refuse({ ...summon, essence: "force" }, 400);
      const first = await app.act(summon);
      expect(first.play.drake).toMatchObject({ hp: 20, essence: "fire" });
      const { stamp } = first.play.drake!;
      expect(slots(first, 1)).toBe(slots(ready, 1));
      await app.refuse(breath);
      await app.refuse({ ...summon, stamp });
      const seven = await app.advance(7);
      expect(seven.ranger?.drake).toMatchObject({ fang: true, perfected: false });
      const eleven = await app.advance(11);
      expect(left(eleven)).toEqual([0, 1, undefined]);
      await app.refuse({ ...breath, poolId: "slot:3" });
      await app.act(breath);
      await app.refuse({ ...breath, poolId: "slot:2" });
      const before = await app.advance(15);
      expect(left(before)).toEqual([0, 0, 5]);
      expect(before.ranger?.drake?.perfected).toBe(true);
      const replace = { ...summon, essence: "acid", stamp, poolId: "slot:1" };
      for (const action of [replace, { ...breath, poolId: "slot:3" }]) {
        const command = { kind: "primalBeast", action, expected: (await app.read()).revisions };
        await app.command(command).expect(200);
        await app.command(command).expect(409);
      }
      await app.refuse(replace);
      await app.refuse({ type: "damage", stamp, amount: 10 });
      const resistance = before.ranger!.drake!.resistance!;
      await app.run({ kind: "spendPool", poolId: resistance, amount: 1 });
      const { before: held, after } = await app.unchanged();
      expect(after.revisions).toEqual(held.revisions);
      expect(after.play.drake).toMatchObject({ hp: 80, essence: "acid" });
      expect(left(after)).toEqual([0, 0, 4]);
      for (const level of [1, 3]) expect(slots(after, level)).toBe(slots(before, level)! - 1);
      const down = await app.act({ type: "damage", stamp: after.play.drake!.stamp, amount: 80 });
      expect(down.play.drake).toBeUndefined();
      await app.refuse({ type: "revive", stamp: after.play.drake!.stamp, poolId: "slot:1", withinHour: true });
      const rested = await app.run(long);
      expect(left(rested)).toEqual([1, 1, 5]);
      expect(rested.play.drake).toBeUndefined();
      expect(left(await app.act(breath))).toEqual([1, 0, 5]);
    }, 60000,
  );

  test("Undo, retake and Update keep the payments and only the body whose award survived", async () => {
    const app = await world();
    for (const level of [3, 7, 11, 15]) await app.advance(level);
    const first = await app.act(summon);
    await app.act(breath);
    await app.run({ kind: "spendPool", poolId: first.ranger!.drake!.resistance, amount: 2 });
    for (const level of [15, 11, 7, 3]) {
      const lower = await app.undo(level, app.options);
      expect(lower.play.drake?.hp).toBe(level === 3 ? undefined : 5 * level);
      const restored = await app.advance(level);
      expect(restored.play.drake).toEqual(lower.play.drake);
      expect(left(restored)).toEqual([0, level >= 11 ? 0 : undefined, level >= 15 ? 3 : undefined]);
      const feature = restored.build.features.find(row => row.level === level && row.source.book === "FTD" && (level !== 3 || row.name === "Drake Companion"))!;
      await app.edit(feature.source.catalogId!, { description: "Updated drake feature." });
      const updated = await app.run({ kind: "refreshOrigin", originRef: "feature:" + feature.id });
      expect(updated.play.drake).toEqual(lower.play.drake);
      expect(left(updated)).toEqual(left(restored));
    }
    await app.refuse(summon);
    const paid = await app.act({ ...summon, poolId: "slot:1" });
    expect(paid.play.drake?.stamp).not.toBe(first.play.drake?.stamp);
    await app.undo(3, app.options);
    await app.run(long);
    expect(left(await app.advance(15))).toEqual([1, 1, 5]);
  }, 90000);

  test("Make manual keeps both spent counters through Update, paid actions and Undo with retake", async () => {
    const app = await world();
    await app.advance(11);
    await app.act(summon);
    const spent = await app.act(breath);
    const { reconfigurePool } = await import(/* @vite-ignore */ `${CLIENT}/features/buildChanges.js`) as {
      reconfigurePool(pool: PcPoolDefinition, config: { capacity: number; recovery: "long" }): PcPoolDefinition;
    };
    const { summon: bodyId, breath: breathId } = spent.ranger!.drake!;
    const build = structuredClone(spent.build);
    build.pools = build.pools.map(row => row.id === bodyId || row.id === breathId
      ? reconfigurePool(row, { capacity: 1, recovery: "long" }) : row);
    await app.save({ build, expectedRevision: spent.revisions.build }, app.owner.token).expect(200);
    const manual = await app.read();
    expect(manual.ranger?.drake).toEqual(spent.ranger?.drake);
    expect(left(manual)).toEqual([0, 0, undefined]);
    for (const id of [bodyId!, breathId!]) expect(manual.build.pools.find(row => row.id === id)!.scaling).toBeUndefined();
    await app.refuse(breath);
    await app.refuse({ ...summon, stamp: spent.play.drake!.stamp });
    const paid = await app.act({ ...summon, stamp: spent.play.drake!.stamp, poolId: "slot:1" });
    const both = await app.act({ ...breath, poolId: "slot:3" });
    for (const level of [1, 3]) expect(slots(both, level)).toBe(slots(spent, level)! - 1);
    for (const id of [bodyId!, breathId!]) {
      const award = manual.build.features.find(row => row.poolIds?.includes(id))!;
      await app.edit(award.source.catalogId!, { description: "Updated after editing uses." });
      const updated = await app.run({ kind: "refreshOrigin", originRef: "feature:" + award.id });
      expect(updated.play.drake).toEqual(paid.play.drake);
      expect(left(updated)).toEqual([0, 0, undefined]);
    }
    await app.undo(3, app.options);
    const retaken = await app.advance(11);
    expect(retaken.play.drake).toBeUndefined();
    expect(left(retaken)).toEqual([0, 0, undefined]);
    await app.refuse(summon);
    await app.refuse(breath);
  }, 60000);

  test("a second Drakewarden on an older pair keeps the original drake and its payments", async () => {
    const app = await world();
    await app.advance(11);
    const { stamp } = (await app.act(summon)).play.drake!;
    await app.act(breath);
    const paid = await app.act({ type: "damage", stamp, amount: 13 });
    // Only an older sheet can already have both classes. The player takes Hunter 3 through a normal save.
    const hunter = app.options.find(row => row.kind === "class" && row.name === "Hunter")!;
    const classId = "hunter" as PcClassId;
    const old = structuredClone(paid.build);
    old.classes.push({ id: classId, origin: pcBuildOrigin(hunter), hitDie: 10, level: 2 });
    for (const level of [12, 13]) old.levels!.push({ classId, level, spells: [] });
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, old, paid.revisions.build + 1));
    const { build, revisions } = await app.read();
    build.classes[1].level = 3;
    build.classes[1].subclass = pcBuildOrigin(app.options.find(row => row.id === build.classes[0].subclass!.catalogId)!);
    build.levels!.push({ level: 14, classId, spells: [] });
    await app.save({ build, expectedRevision: revisions.build }, app.owner.token).expect(200);
    const both = await app.read();
    expect(both.play.drake).toEqual(paid.play.drake);
    expect(both.ranger?.drake).toEqual(paid.ranger?.drake);
    expect(left(both)).toEqual([0, 0, undefined]);
    await app.refuse(breath);
    expect((await app.act({ type: "heal", stamp, amount: 1 })).play.drake?.hp).toBe(48);
  }, 60000);

  test("a hidden award on an earlier save still works, a hand-linked substitute never does", async () => {
    const app = await world();
    const sheet = await app.advance(3);
    const build = structuredClone(sheet.build);
    const feature = build.features.find(row => row.name === "Drake Companion")!;
    feature.name = "Ash";
    for (const row of build.features) row.source.applied = row.source.applied?.filter(mark => !mark.startsWith("award."));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, sheet.revisions.build + 1));
    await app.run({ kind: "spendPool", poolId: feature.poolIds![0], amount: 1 });
    const hidden = [feature.source.catalogId!, build.classes[0].subclass!.catalogId!];
    for (const id of hidden) await app.hide(id);
    await app.unchanged();
    await app.refuse(summon);
    expect((await app.act({ ...summon, poolId: "slot:1" })).play.drake?.hp).toBe(20);
    for (const id of hidden) await app.hide(id, false);
    const current = await app.read();
    const copy = current.build.features.find(row => row.id === feature.id)!;
    copy.id = "forged" as PcFeatureId;
    copy.source.applied = ["award.subclass:" + copy.classId];
    await app.save({ build: current.build, expectedRevision: current.revisions.build }, app.owner.token).expect(200);
    const lost = await app.read();
    expect([lost.ranger?.drake, lost.play.drake]).toEqual([undefined, undefined]);
    await app.refuse({ ...summon, poolId: "slot:1" });
  }, 60000);

  test("an expired Dead condition cannot take a living Ranger’s drake at release", async () => {
    const app = await world();
    await app.advance(11);
    const { stamp } = (await app.act(summon)).play.drake!;
    const fight = await wizardEncounter(app);
    await savedDeath(fight, true);
    await fight.board.send(removeEntity(0));
    expect((await app.read()).play.drake?.stamp).toBe(stamp);
  }, 60000);

  test("the bound sheet accepts damage and Breath, refuses replacement and rest, and loses the drake on its owner's death", async () => {
    const app = await world();
    await app.advance(11);
    const { stamp } = (await app.act(summon)).play.drake!;
    const fight = await wizardEncounter(app, true);
    await app.refuse({ ...summon, stamp, poolId: "slot:1" });
    await app.command({ ...long, expected: (await app.read()).revisions }).expect(409);
    expect((await app.act({ type: "damage", stamp, amount: 5 })).play.drake?.hp).toBe(55);
    await fight.board.send({ type: "setConditions", values: { targetId: 0, conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } });
    await app.refuse(breath);
    await fight.board.send({ type: "setConditions", values: { targetId: 0, conditions: [] } });
    expect(left(await app.act(breath))).toEqual([0, 0, undefined]);
    await fight.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await fight.board.send({ type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 3 } });
    await fight.board.send(removeEntity(0));
    expect((await app.read()).play.drake).toBeUndefined();
  }, 60000);
});
