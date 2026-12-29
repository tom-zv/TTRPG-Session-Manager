import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcStartingChoices, PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildOrigin, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { FIGHTER_MARK } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const other = "second" as PcClassId;
const second = (build: PcBuild, origin: PcBuildOrigin): PcBuild => ({
  ...build, classes: [...build.classes, { id: other, level: 1, hitDie: 10, origin }],
  levels: [...build.levels!, { level: 2, classId: other, spells: [] }],
});
const refusal = "Continue the existing Fighter instead of adding a second printing.";

async function start(name: string) {
  const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["fighter", "XPHB"], ["warrior", "WoW"]) });
  const first = await app.option("class", name);
  await app.save(app.levelTo(await app.read(), first, 1)).expect(200);
  const sheet = await app.read();
  const claim = async (choices: PcStartingChoices, status = 200, expected?: typeof sheet.revisions) =>
    app.command({ kind: "startingGear", choices, expected: expected ?? (await app.read()).revisions }).expect(status);
  const hide = (option: PcCatalogOptionDetail) =>
    asToken(app.http.put(`/api/dnd5e/pc-options/${option.id}/visibility`), app.gm.token).send({ hidden: true }).expect(200);
  return { app, first, sheet, claim, hide };
}

const take = (option: PcCatalogOptionDetail, value: string): PcStartingPackage =>
  ({ optionId: option.id, revision: option.revision ?? 0, choice: "equipment", answers: [{ key: "pack-0", value }] });

describe.skipIf(!existsSync(pinnedData))("Fighter and Warrior are one class", () => {
  test.each([["Fighter", "Warrior"], ["Warrior", "Fighter"]])("a %s advances but cannot also take %s, even with the link hidden", async (name, alternative) => {
    const { app, first, sheet, hide } = await start(name);
    expect(sheet.build.classes[0].origin.applied).toContain(FIGHTER_MARK + first.source);
    const linked = await app.option("class", alternative);
    const build = () => second(sheet.build, { name: "Other", catalogId: linked.id, choices: [] });
    expect(await app.refused([], { build: build() })).toContain(refusal);
    await hide(first);
    expect(await app.refused([], { build: build() })).toContain(refusal);
  });

  test("a saved Fighter without the mark is known by its live link, and a saved pair stays editable", async () => {
    const { app, first, sheet } = await start("Fighter");
    const warrior = await app.option("class", "Warrior");
    const unmarked: PcBuild = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, applied: undefined } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unmarked, sheet.revisions.build + 1));
    expect(await app.refused([], { build: second(unmarked, pcBuildOrigin(warrior)) })).toContain(refusal);

    const pair = second(unmarked, pcBuildOrigin(warrior));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, sheet.revisions.build + 2));
    expect((await app.unchanged()).after.build.classes.map(row => row.origin.name)).toEqual(["Fighter", "Warrior"]);
    const single = await app.saved([], { build: sheet.build });
    expect(single.build.classes.map(row => row.origin.catalogId)).toEqual([first.id]);
    const custom = await app.saved([], { build: second(single.build, { name: "Warrior" }) });
    expect(custom.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, undefined]);
  });

  test("a custom Fighter does not block the printed Warrior", async () => {
    const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["fighter", "XPHB"], ["warrior", "WoW"]) });
    const before = await app.read();
    const custom: PcBuild = { ...before.build, classes: [{ id: "first" as PcClassId, level: 1, hitDie: 10, origin: { name: "Fighter" } }],
      startingClassId: "first" as PcClassId, levels: [{ level: 1, classId: "first" as PcClassId, spells: [] }] };
    await app.save({ expectedRevision: before.revisions.build, build: custom }).expect(200);
    const sheet = await app.read();
    const saved = await app.saved([], { build: second(sheet.build, pcBuildOrigin(await app.option("class", "Warrior"))) });
    expect(saved.build.classes).toHaveLength(2);
  });

  test.each(["Fighter", "Warrior"])("a new %s claims one printed package once", async name => {
    const { app, first, sheet, claim } = await start(name);
    await claim({ firstClass: take(first, "Z") }, 409);
    await claim({ firstClass: take(first, "B") }, 409, { ...sheet.revisions, build: sheet.revisions.build - 1 });
    await claim({ firstClass: take(first, "A") });
    const gained = await app.read();
    expect(gained.inventory.items.map(row => [row.name, row.quantity])).toEqual([
      ["Chain Mail", 1], ["Greatsword", 1], ["Flail", 1], ["Javelin", 8], ["Dungeoneer's Pack", 1]]);
    expect(gained.play.coins.gp).toBe(4);
    expect(gained.play.startingGear).toEqual({ firstClass: "equipment" });
    await claim({ firstClass: take(first, "B") }, 409);
    await app.undo(1, [first]);
    await app.save(app.levelTo(await app.read(), first, 1)).expect(200);
    expect((await app.read()).play.startingGear).toEqual({ firstClass: "equipment" });
    await claim({ firstClass: take(first, "C") }, 409);
    expect((await app.read()).inventory).toEqual(gained.inventory);
  });

  test("a second class never claims", async () => {
    const { app, first, claim } = await start("Fighter");
    await app.save(app.levelTo(await app.read(), first, 2)).expect(200);
    await claim({ firstClass: take(first, "C") }, 409);
    expect((await app.read()).play.startingGear).toBeUndefined();
  });
});
