import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

async function printedDruids() {
  const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["druid", "XPHB"], ["druid", "WoW"]) });
  const { rows } = (await asToken(app.http.get(
    `/api/dnd5e/pc-options?campaignId=${app.campaign.id}&kind=class&limit=100`), app.owner.token).expect(200)).body as PcCatalogPage;
  const druid = (source: string) => app.detail(rows.find(row => row.name === "Druid" && row.source === source)!.id);
  return { ...app, druid };
}

const second = "second" as PcClassId;

describe.skipIf(!existsSync(pinnedData))("Warcraft uses the Player's Handbook Druid class", () => {
  test.each([["XPHB", "WoW"], ["WoW", "XPHB"]])("the %s Druid levels up and cannot take %s with a forged name", async (book, other) => {
    const app = await printedDruids();
    const first = await app.druid(book);
    await app.save(app.levelTo(await app.read(), first, 1)).expect(200);
    const before = await app.read();
    const duplicate: PcBuild = {
      ...before.build,
      classes: [...before.build.classes, { id: second, hitDie: 8, level: 1,
        origin: { name: "Forged", catalogId: (await app.druid(other)).id, choices: [] } }],
      levels: [...before.build.levels!, { level: 2, classId: second, spells: [] }],
    };
    expect(await app.refused([], { build: duplicate })).toContain("Continue the existing Druid instead of adding a second printing.");
    await app.save(app.levelTo(before, first, 2)).expect(200);
    expect((await app.read()).build.classes.map(row => [row.origin.book, row.level])).toEqual([[book, 2]]);
  });

  test("a saved pair still loads, can lose its second row and can add a custom Druid", async () => {
    const app = await printedDruids();
    const first = await app.druid("XPHB");
    await app.save(app.levelTo(await app.read(), first, 1)).expect(200);
    const before = await app.read();
    const origin = pcBuildOrigin(await app.druid("WoW"));
    const add = (build: PcBuild, source: typeof origin): PcBuild => ({
      ...build, classes: [...build.classes, { id: second, hitDie: 8, level: 1, origin: source }],
      levels: [...build.levels!, { level: 2, classId: second, spells: [] }],
    });
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, add(before.build, origin), before.revisions.build + 1));
    const retained = (await app.unchanged()).after;
    expect(retained.build.classes.map(row => row.origin.book)).toEqual(["XPHB", "WoW"]);
    const removed = await app.saved([], { build: before.build });
    expect(removed.build.classes).toHaveLength(1);
    const custom = await app.saved([], { build: add(removed.build, { name: "Druid" }) });
    expect(custom.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, undefined]);
  });
});
