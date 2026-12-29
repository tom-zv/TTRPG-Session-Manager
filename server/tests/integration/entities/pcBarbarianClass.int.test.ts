import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcAcquireRequest, PcBuild, PcBuildOrigin, PcClassId, PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const other = "second" as PcClassId;
const second = (build: PcBuild, origin: PcBuildOrigin): PcBuild => ({
  ...build, classes: [...build.classes, { id: other, level: 1, hitDie: 12, origin }],
  levels: [...build.levels!, { level: build.levels!.length + 1, classId: other, spells: [] }],
});
const take = (option: PcCatalogOptionDetail, choice: PcStartingPackage["choice"]): PcStartingPackage =>
  ({ optionId: option.id, revision: option.revision ?? 0, choice, answers: [] });
const printings = ["XPHB", "WoW"];
const otherThan = (source: string) => source === "WoW" ? "XPHB" : "WoW";
const refusal = "Continue the existing Barbarian instead of adding a second printing.";

async function world(throughLevel = 2) {
  const app = await pinnedWorld({
    throughLevel, classFile: pinnedClasses(["barbarian", "XPHB"], ["shaman", "WoW"]),
    // The weapon kinds Weapon Mastery offers.
    baseItems: (JSON.parse(readFileSync(join(pinnedData, "items-base.json"), "utf8")) as { baseitem: object[] }).baseitem,
    backgrounds: [{ name: "Guard", source: "XPHB", edition: "one", startingEquipment: [{ A: ["spear|xphb", { value: 1400 }], B: [{ value: 5000 }] }] }],
  });
  const options = await app.previewOptions();
  const barbarian = (source: string) => options.find(row => row.kind === "class" && row.source === source)!;
  const start = async (first: PcCatalogOptionDetail, level = 1) => {
    await app.save(app.levelTo(await app.read(), first, level)).expect(200);
    return app.read();
  };
  /** The second class as a forged request sends it, with every line its level 1 would give. */
  const forged = (build: PcBuild, entity: PcSheet["entity"], option: PcCatalogOptionDetail) => {
    const next = second(build, pcBuildOrigin(option));
    const keys = resolveAcquirePlan(option, { build: next, entity, classId: other, characterLevel: next.levels!.length }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.unticked !== "choice").map(line => line.key);
    return { build: next, acquire: [{ optionId: option.id, classId: other, classLevel: 1, keys }] };
  };
  const addBackground = async () => {
    const guard = await app.option("background", "Guard");
    const blank = await app.read();
    await app.save({ expectedRevision: blank.revisions.build, build: { ...blank.build, background: pcBuildOrigin(guard) } }).expect(200);
    return guard;
  };
  return { ...app, barbarian, start, forged, addBackground };
}

describe.skipIf(!existsSync(pinnedData))("Barbarian and Shaman printings", () => {
  test.each(printings)("a level 6 %s Barbarian progression cannot start the other one, even after losing the link", async source => {
    const app = await world(6);
    const first = app.barbarian(source);
    const sheet = await app.start(first, 6);
    expect(sheet.build.classes[0].origin.applied).toContain("effect.barbarian=" + source);
    const { build, acquire } = app.forged(sheet.build, sheet.entity, app.barbarian(otherThan(source)));
    expect(await app.refused(acquire, { build })).toContain(refusal);
    expect(await app.read()).toEqual(sheet);
    await app.hide(first.id);
    expect(await app.refused(acquire, { build })).toContain(refusal);
  });

  test("one request cannot add both printings", async () => {
    const app = await world();
    const blank = await app.read();
    const [first, last] = [app.barbarian("XPHB"), app.barbarian("WoW")];
    const id = "first" as PcClassId;
    const build = second({ ...blank.build, startingClassId: id, classes: [{ id, origin: pcBuildOrigin(first), level: 1, hitDie: 12 }],
      levels: [{ level: 1, classId: id, spells: [] }] }, pcBuildOrigin(last));
    expect(await app.refused([], { build })).toContain(refusal);
  });

  test("an older unmarked pair keeps its own Rages through a save and Undo", async () => {
    const app = await world();
    const [first, last] = [app.barbarian("XPHB"), app.barbarian("WoW")];
    const sheet = await app.start(first);
    // Make the pair as an earlier build could: while the first class had no link, the second was acquired normally.
    const unlinked = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, origin: { name: "Barbarian" } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unlinked, sheet.revisions.build + 1));
    const bare = await app.read();
    const added = app.forged(bare.build, bare.entity, last);
    const both = await app.saved(added.acquire, { build: added.build });
    const unmarked = { ...both.build, classes: both.build.classes.map((entry, at) => ({ ...entry,
      origin: { ...at === 0 ? sheet.build.classes[0].origin : entry.origin, applied: undefined } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unmarked, both.revisions.build + 1));

    const { after } = await app.unchanged();
    expect(after.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, last.id]);
    expect(after.build.pools.filter(pool => pool.label === "Rages")).toHaveLength(2);
    const single = await app.undo(2, [first, last]);
    expect(single.build.classes.map(row => row.origin.catalogId)).toEqual([first.id]);
    expect(single.build.pools.filter(pool => pool.label === "Rages")).toEqual([sheet.build.pools.find(pool => pool.label === "Rages")]);
    expect(await app.refused([], { build: second(single.build, pcBuildOrigin(last)) })).toContain(refusal);
  });

  test("a custom namesake stays independent and a client cannot write the class mark", async () => {
    const app = await world();
    const blank = await app.read();
    const id = "custom" as PcClassId;
    const custom = await app.saved([], { build: {
      ...blank.build, startingClassId: id,
      classes: [{ id, origin: { name: "Shaman", applied: ["effect.barbarian=WoW"] }, level: 1, hitDie: 12 }],
      levels: [{ level: 1, classId: id, spells: [] }],
    } });
    expect(custom.build.classes[0].origin.applied).toBeUndefined();
    const printed = app.barbarian("XPHB");
    const forgedOrigin = { ...pcBuildOrigin(printed), applied: ["effect.barbarian=WoW"] };
    const sheet = await app.saved([], { build: second(custom.build, forgedOrigin) });
    expect(sheet.build.classes.map(row => row.origin.catalogId)).toEqual([undefined, printed.id]);
    expect(sheet.build.classes[1].origin.applied).toContain("effect.barbarian=XPHB");
    expect(sheet.build.classes[1].origin.applied).not.toContain("effect.barbarian=WoW");
  });

  test.each(printings)("a lawful multiclass into the %s progression gets only the multiclass training and two masteries", async source => {
    const app = await world();
    const blank = await app.read();
    const id = "custom" as PcClassId;
    const custom = await app.saved([], { build: {
      ...blank.build, startingClassId: id, classes: [{ id, origin: { name: "Scholar" }, level: 1, hitDie: 6 }],
      levels: [{ level: 1, classId: id, spells: [] }],
    } });
    const option = app.barbarian(source);
    const added = app.forged(custom.build, custom.entity, option);
    const sheet = await app.saved(added.acquire, { build: added.build });
    expect(sheet.build.training.armor).toEqual(["Shield"]);
    expect(sheet.build.training.weapons).toEqual(["Martial"]);
    expect(sheet.build.saves).toEqual(custom.build.saves);
    expect(sheet.build.skills).toEqual(custom.build.skills);
    // The questions the new class asks: its two masteries, and no skills or tools.
    expect(pcAcquireChoices(option, { build: sheet.build, classId: other, characterLevel: 2 }))
      .toMatchObject([{ key: "weapon-mastery-1", count: 2 }]);
    await app.command({ kind: "startingGear", expected: sheet.revisions, choices: { firstClass: take(option, "equipment") } }).expect(409);
  });

  test.each(printings)("a %s Soldier claims the class equipment once, through Undo and a changed class", async source => {
    const app = await world();
    const guard = await app.addBackground();
    const [first, last] = [app.barbarian(source), app.barbarian(otherThan(source))];
    const sheet = await app.start(first);
    const claim = { kind: "startingGear", expected: sheet.revisions,
      choices: { firstClass: take(first, "equipment"), background: take(guard, "equipment") } };
    await app.command(claim).expect(200);
    const gained = await app.read();
    expect(gained.inventory.items.map(row => [row.name, row.quantity])).toEqual([
      ["Greataxe", 1], ["Handaxe", 4], ["Explorer's Pack", 1], ["Spear", 1]]);
    expect(gained.play.coins.gp).toBe(29);
    expect(gained.play.startingGear).toEqual({ firstClass: "equipment", background: "equipment" });
    await app.command(claim).expect(409);
    await app.command({ ...claim, expected: gained.revisions }).expect(409);
    await app.undo(1, [first]);
    await app.start(last);
    const changed = await app.read();
    await app.command({ kind: "startingGear", expected: changed.revisions, choices: { firstClass: take(last, "gold") } }).expect(409);
    expect((await app.read()).inventory).toEqual(gained.inventory);
    expect((await app.read()).play.coins.gp).toBe(29);
  });

  test.each([["XPHB", "gold", 89], ["WoW", "gold", 89], ["XPHB", "manual", 14], ["WoW", "manual", 14]] as const)(
    "a %s Soldier who takes the class %s choice holds %i GP and records it", async (source, choice, gp) => {
      const app = await world();
      const guard = await app.addBackground();
      const first = app.barbarian(source);
      const sheet = await app.start(first);
      await app.command({ kind: "startingGear", expected: sheet.revisions, choices: { background: take(guard, "equipment") } }).expect(200);
      const before = await app.read();
      await app.command({ kind: "startingGear", expected: before.revisions, choices: { firstClass: take(first, choice) } }).expect(200);
      const gained = await app.read();
      expect(gained.play.coins.gp).toBe(gp);
      expect(gained.inventory.items).toEqual(before.inventory.items);
      expect(gained.play.startingGear).toEqual({ firstClass: choice, background: "equipment" });
    });
});

describe.skipIf(!existsSync(pinnedData))("a Rage pays for a restored use", () => {
  /** The Shaman's own Berserker is a copy of the revised one, whose features it holds. */
  const records = (throughLevel: number, name?: string) => ({ throughLevel, classFile: pinnedClasses(
    ["barbarian", "XPHB", ...name ? [name + "|XPHB"] : []], ["shaman", "WoW", ...name === "Berserker" ? ["Berserker|WoW"] : []]) });

  async function rageWorld(...args: Parameters<typeof pinnedWorld>) {
    const app = await pinnedWorld(...args);
    const options = await app.previewOptions();
    const klass = (source: string) => options.find(row => row.kind === "class" && row.source === source)!;
    const path = (name: string, source: string) => options.find(row => row.kind === "subclass" && row.name === "Path of the " + name && row.source === source)!;
    /** Every line of the option and of the features under it, as Build's preview confirms them. */
    const requests = (build: PcBuild, target: PcCatalogOptionDetail, characterLevel: number, classId = ID): PcAcquireRequest[] => {
      const lines = resolveAcquirePlan(target, { build, classId, characterLevel }).lines.filter(line =>
        line.apply && !line.unticked && !(line.apply.kind === "feature" && line.apply.optionId === target.id));
      return [{ optionId: target.id, classId, keys: lines.map(line => line.key) },
        ...lines.flatMap(line => line.apply?.kind === "feature" ? requests(build, options.find(row => row.id === (line.apply as { optionId: number }).optionId)!, characterLevel, classId) : [])];
    };
    const climb = async (first: PcCatalogOptionDetail, level: number, subclass?: PcCatalogOptionDetail) => {
      const { build } = app.levelTo(await app.read(), first, level);
      if (subclass) build.classes[0].subclass ??= pcBuildOrigin(subclass);
      return app.saved([...requests(build, first, level), ...subclass ? requests(build, subclass, level) : []], { build });
    };
    const pool = (sheet: PcSheet, key: string, classId = ID) =>
      sheet.build.pools.find(row => row.resourceKey === key && row.scaling?.classId === classId)!.id;
    const spend = async (poolId: string, amount = 1) =>
      app.command({ kind: "spendPool", poolId, amount, expected: (await app.read()).revisions }).expect(200);
    const pay = (from: PcSheet, poolId: string, payerId: string) => app.command({ kind: "exchangePool", poolId, payerId, expected: from.revisions });
    const rest = async (kind: "short" | "long") =>
      app.command({ kind: "rest", rest: { kind, completed: true }, expected: (await app.read()).revisions }).expect(200);
    return { ...app, options, klass, path, requests, climb, pool, spend, pay, rest };
  }

  test.each([
    ["WoW", undefined, 3, "primal-knowledge-totem", 3],
    ["XPHB", ["Berserker", "XPHB"], 14, "intimidating-presence", 5],
    ["WoW", ["Berserker", "XPHB"], 14, "intimidating-presence", 5],
    ["WoW", ["Berserker", "WoW"], 14, "intimidating-presence", 5],
    ["XPHB", ["Zealot", "XPHB"], 10, "zealous-presence", 4],
    ["WoW", ["Zealot", "XPHB"], 10, "zealous-presence", 4],
  ] as const)("%s with %s at %i restores %s once, and a repeated request pays nothing", async (source, taken, level, key, uses) => {
    const app = await rageWorld(records(level, taken?.[0]));
    const start = await app.climb(app.klass(source), level, taken && app.path(taken[0], taken[1]));
    const [target, rages] = [app.pool(start, key), app.pool(start, "rages")];
    const left = async (id: string) => (await app.read()).calculated.pools.find(row => row.id === id)!.current;
    await app.pay(start, target, rages).expect(409);
    await app.spend(target);
    const spent = await app.read();
    await app.pay(spent, target, rages).expect(200);
    // The reply was lost: the same request again, and then a fresh press on a use that is already back.
    await app.pay(spent, target, rages).expect(409);
    const paid = await app.read();
    await app.pay(paid, target, rages).expect(409);
    expect(await app.read()).toEqual(paid);
    expect(paid.revisions).toEqual({ ...spent.revisions, play: spent.revisions.play + 1 });
    expect(paid.play).toEqual({ ...spent.play, spent: { [rages]: 1 } });
    expect([await left(target), await left(rages)]).toEqual([1, uses - 1]);

    await app.spend(target);
    await app.spend(rages, uses - 1);
    const empty = await app.read();
    await app.pay(empty, target, rages).expect(409);
    expect(await app.read()).toEqual(empty);
    await app.rest("short");
    expect([await left(target), await left(rages)]).toEqual([0, 1]);
    await app.rest("long");
    expect((await app.read()).play.spent).toEqual({});
  });

  test("Undo below Shaman 3 takes the Totem's payment away and the level retaken offers it once", async () => {
    const app = await rageWorld(records(3));
    const shaman = app.klass("WoW");
    const start = await app.climb(shaman, 3);
    const [old, rages] = [app.pool(start, "primal-knowledge-totem"), app.pool(start, "rages")];
    await app.spend(old);
    await app.pay(await app.read(), old, rages).expect(200);
    await app.spend(old);
    const below = await app.undo(3, app.options);
    expect(below.build.pools.map(row => row.resourceKey)).toEqual(["rages"]);
    await app.pay(below, old, rages).expect(409);
    const again = await app.climb(shaman, 3);
    const totems = again.build.pools.filter(row => row.resourceKey === "primal-knowledge-totem");
    expect(totems).toHaveLength(1);
    await app.spend(totems[0].id);
    await app.pay(await app.read(), totems[0].id, rages).expect(200);
    const pools = (await app.read()).calculated.pools;
    expect([totems[0].id, rages].map(id => pools.find(row => row.id === id)!.current)).toEqual([1, 1]);
  });

  test("an older Shaman and Barbarian pair pays from the Shaman's own Rages, whichever owner a request claims", async () => {
    const app = await rageWorld(records(3));
    const [shaman, barbarian] = [app.klass("WoW"), app.klass("XPHB")];
    const start = await app.climb(shaman, 3);
    // Make the pair as an earlier build could: while the first class had no link, the second was acquired normally.
    const unlinked = { ...start.build, classes: start.build.classes.map(entry => ({ ...entry, origin: { name: "Shaman" } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unlinked, start.revisions.build + 1));
    const bare = await app.read();
    const next = second(bare.build, pcBuildOrigin(barbarian));
    const both = await app.saved(app.requests(next, barbarian, 4, other), { build: next });
    const linked = { ...both.build, classes: both.build.classes.map((entry, at) => at === 0 ? { ...entry, origin: start.build.classes[0].origin } : entry) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, linked, both.revisions.build + 1));
    await app.save({ expectedRevision: both.revisions.build + 1, build: (await app.read()).build }).expect(200);

    const sheet = await app.read();
    const [totem, own, others] = [app.pool(sheet, "primal-knowledge-totem"), app.pool(sheet, "rages"), app.pool(sheet, "rages", other)];
    await app.spend(totem);
    const spent = await app.read();
    await app.pay(spent, totem, others).expect(409);
    expect(await app.read()).toEqual(spent);
    // A build that hands the Totem to the Barbarian doesn't get the Barbarian's Rages either.
    const moved: PcBuild = { ...spent.build,
      features: spent.build.features.map(row => row.poolIds?.includes(totem as never) ? { ...row, classId: other } : row),
      pools: spent.build.pools.map(row => row.id === totem ? { ...row, scaling: { ...row.scaling!, classId: other } } : row) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, moved, spent.revisions.build + 1));
    const forged = await app.read();
    for (const payer of [own, others]) await app.pay(forged, totem, payer).expect(409);
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, spent.build, forged.revisions.build + 1));
    await app.pay(await app.read(), totem, own).expect(200);
    expect((await app.read()).play.spent).toEqual({ [own]: 1 });
  });

  test("an older Shaman Berserker gains both payments on Update and keeps spent uses and the player's edits", async () => {
    const pinned = records(14, "Berserker");
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/class-pinned.json", data: pinned.classFile }], races: { race: [] }, backgrounds: { background: [] },
      feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    // The catalog as an import before this rule gave it.
    const earlier = Object.fromEntries(plan.rows.filter(row => row.content.metadata.fighterUse)
      .map(row => [row.key, { metadata: { ...row.content.metadata, fighterUse: undefined } }]));
    const app = await rageWorld(pinned, earlier);
    const start = await app.climb(app.klass("WoW"), 14, app.path("Berserker", "WoW"));
    const [totem, presence, rages] = [app.pool(start, "primal-knowledge-totem"), app.pool(start, "intimidating-presence"), app.pool(start, "rages")];
    await app.spend(totem);
    await app.spend(presence);
    await app.spend(rages, 2);
    const holder = (sheet: PcSheet, id: string) => sheet.build.features.find(row => row.poolIds?.includes(id as never))!;
    const played = await app.read();
    const edits: Partial<PcFeature> = { timing: "bonus action", pinned: true, actionLabel: "My totems" };
    const features = played.build.features.map(row => row.id !== holder(played, totem).id ? row
      : { ...row, ...edits, source: { ...row.source, applied: ["effect.fighterUse=totem"] } });
    await app.save({ expectedRevision: played.revisions.build, build: { ...played.build, features } }, app.owner.token).expect(200);
    await app.load(pinned);
    const old = await app.read();
    const refs = [`class:${ID}`, `subclass:${ID}`, `feature:${holder(old, totem).id}`, `feature:${holder(old, presence).id}`] as const;
    expect(refs.map(ref => old.catalogStates?.[ref])).toEqual(refs.map(() => "changed"));
    for (const id of [totem, presence]) await app.pay(old, id, rages).expect(409);
    for (const originRef of refs) {
      await app.command({ kind: "refreshOrigin", originRef, expected: { build: (await app.read()).revisions.build } }).expect(200);
    }
    const updated = await app.read();
    expect(holder(updated, totem)).toMatchObject(edits);
    expect(updated.build.features.map(row => row.id)).toEqual(old.build.features.map(row => row.id));
    expect(updated.build.pools.map(row => row.id)).toEqual(old.build.pools.map(row => row.id));
    expect(updated.play).toEqual(old.play);
    for (const id of [totem, presence]) await app.pay(await app.read(), id, rages).expect(200);
    expect((await app.read()).play.spent).toEqual({ [rages]: 4 });
  });
});
