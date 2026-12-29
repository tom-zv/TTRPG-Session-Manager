import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcBuild, PcBuildOrigin, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const other = "second" as PcClassId;
const second = (build: PcBuild, origin: PcBuildOrigin): PcBuild => ({
  ...build, classes: [...build.classes, { id: other, level: 1, hitDie: 8, origin }],
  levels: [...build.levels!, { level: 2, classId: other, spells: [] }],
});
const take = (option: PcCatalogOptionDetail, choice: PcStartingPackage["choice"]): PcStartingPackage =>
  ({ optionId: option.id, revision: option.revision ?? 0, choice, answers: [] });

async function world() {
  const app = await pinnedWorld({
    throughLevel: 2, classFile: pinnedClasses(["rogue", "XPHB"], ["rogue", "WoW"]),
    backgrounds: [{ name: "Guard", source: "XPHB", edition: "one", startingEquipment: [{ A: ["spear|xphb", { value: 1200 }], B: [{ value: 5000 }] }] }],
  });
  const options = await app.previewOptions();
  const rogue = (source: string) => options.find(row => row.kind === "class" && row.source === source)!;
  const start = async (first: PcCatalogOptionDetail) => {
    await app.save(app.levelTo(await app.read(), first, 1)).expect(200);
    return app.read();
  };
  return { ...app, rogue, start };
}

describe.skipIf(!existsSync(pinnedData))("Rogue printings", () => {
  test.each(["XPHB", "WoW"])("a %s Rogue cannot start the other progression even after losing the link", async source => {
    const app = await world();
    const first = app.rogue(source);
    const sheet = await app.start(first);
    expect(sheet.build.classes[0].origin.applied).toContain("effect.rogue=" + source);
    const build = second(sheet.build, pcBuildOrigin(app.rogue(source === "WoW" ? "XPHB" : "WoW")));
    const refusal = "Continue the existing Rogue instead of adding a second printing.";
    expect(await app.refused([], { build })).toContain(refusal);
    await app.hide(first.id);
    expect(await app.refused([], { build })).toContain(refusal);
  });

  test("an older unmarked pair survives a save and Undo, and a custom namesake remains independent", async () => {
    const app = await world();
    const first = app.rogue("XPHB");
    const sheet = await app.start(first);
    const unmarked = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, applied: undefined } })) };
    const pair = second(unmarked, pcBuildOrigin(app.rogue("WoW")));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unmarked, sheet.revisions.build + 1));
    expect(await app.refused([], { build: pair })).toContain("Continue the existing Rogue instead of adding a second printing.");
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, sheet.revisions.build + 2));
    expect((await app.unchanged()).after.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, app.rogue("WoW").id]);
    const single = await app.undo(2, [first, app.rogue("WoW")]);
    expect(single.build.classes.map(row => row.origin.catalogId)).toEqual([first.id]);
    const custom = await app.saved([], { build: second(single.build, { name: "Rogue" }) });
    expect(custom.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, undefined]);
  });

  test("a printed Rogue can follow a custom Rogue without gaining starting gear", async () => {
    const app = await world();
    const blank = await app.read();
    const id = "custom" as PcClassId;
    const custom = await app.saved([], { build: {
      ...blank.build, startingClassId: id, classes: [{ id, origin: { name: "Rogue" }, level: 1, hitDie: 8 }],
      levels: [{ level: 1, classId: id, spells: [] }],
    } });
    const rogue = app.rogue("WoW");
    const sheet = await app.saved([], { build: second(custom.build, pcBuildOrigin(rogue)) });
    expect(sheet.build.classes.map(row => row.origin.catalogId)).toEqual([undefined, rogue.id]);
    await app.command({ kind: "startingGear", expected: sheet.revisions, choices: { firstClass: take(rogue, "gold") } }).expect(409);
    expect((await app.read()).play.startingGear).toBeUndefined();
  });

  test.each(["XPHB", "WoW"])("a %s Rogue claims gear alongside a background only once", async source => {
    const app = await world();
    const first = app.rogue(source);
    const guard = await app.option("background", "Guard");
    const blank = await app.read();
    await app.save({ expectedRevision: blank.revisions.build, build: { ...blank.build, background: pcBuildOrigin(guard) } }).expect(200);
    const sheet = await app.start(first);
    await app.command({ kind: "startingGear", expected: sheet.revisions,
      choices: { firstClass: take(first, "equipment"), background: take(guard, "equipment") } }).expect(200);
    const gained = await app.read();
    expect(gained.inventory.items.map(row => [row.name, row.quantity])).toEqual([
      ["Leather Armor", 1], ["Dagger", 2], ["Shortsword", 1], ["Shortbow", 1], ["Arrow", 20], ["Quiver", 1],
      ["Thieves' Tools", 1], ["Burglar's Pack", 1], ["Spear", 1],
    ]);
    expect(gained.play.coins.gp).toBe(20);
    expect(gained.play.startingGear).toEqual({ firstClass: "equipment", background: "equipment" });
    await app.command({ kind: "startingGear", expected: gained.revisions, choices: { firstClass: take(first, "gold") } }).expect(409);
    expect((await app.read()).play.coins.gp).toBe(20);
  });

  test.each(["XPHB", "WoW"])("a %s Rogue can take 100 GP alone", async source => {
    const app = await world();
    const first = app.rogue(source);
    const sheet = await app.start(first);
    await app.command({ kind: "startingGear", expected: sheet.revisions, choices: { firstClass: take(first, "gold") } }).expect(200);
    const gained = await app.read();
    expect(gained.play.coins.gp).toBe(100);
    expect(gained.play.startingGear).toEqual({ firstClass: "gold" });
    expect(gained.inventory.items).toEqual([]);
  });
});
