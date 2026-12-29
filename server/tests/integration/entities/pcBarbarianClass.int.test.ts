import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcBuild, PcBuildOrigin, PcClassId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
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
    expect(sheet.build.savingThrows).toEqual(custom.build.savingThrows);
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
