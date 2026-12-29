import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import type { PcBuild, PcBuildOrigin, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const second = "second" as PcClassId;
const add = (build: PcBuild, origin: PcBuildOrigin): PcBuild => ({
  ...build, classes: [...build.classes, { id: second, level: 1, hitDie: 10, origin }],
  levels: [...build.levels!, { level: 2, classId: second, spells: [] }],
});

async function printings() {
  const classFile = pinnedClasses(["paladin", "XPHB", "Devotion|XPHB"], ["paladin", "WoW"], ["deathknight", "WoW", "Ebon Blade|WoW"]);
  const app = await pinnedWorld({ throughLevel: 2, classFile });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE kind = 'class'");
  const all = await Promise.all(rows.map(row => app.detail(Number(row.id))));
  const by = (name: string, source: string) => all.find(row => row.name === name && row.source === source)!;
  return { ...app, alternatives: [by("Paladin", "XPHB"), by("Paladin", "WoW"), by("Death Knight", "WoW")] };
}

describe.skipIf(!existsSync(join(pinnedData, "class/class-deathknight.json")))("one official Paladin progression", () => {
  test("the locked resolver rejects another official printing in all six orders, even when renamed", async () => {
    const app = await printings();
    const { build, revisions } = await app.read();
    let revision = revisions.build;
    for (const first of app.alternatives) {
      const saved = {
        ...build, startingClassId: ID, classes: [{ id: ID, level: 1, hitDie: 10 as const, origin: pcBuildOrigin(first) }],
        levels: [{ level: 1, classId: ID, spells: [] }],
      };
      await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, saved, ++revision));
      for (const other of app.alternatives.filter(row => row !== first)) {
        const duplicate = add(saved, { name: "Other", catalogId: other.id, choices: [] });
        expect(await app.refused([], { build: duplicate })).toContain("Continue the existing Paladin instead of adding a second printing.");
      }
      expect((await app.read()).build.classes.map(row => row.origin.catalogId)).toEqual([first.id]);
    }
  });

  test("a saved pair may stay, remove one class, advance the other and add a custom namesake", async () => {
    const app = await printings();
    const [first, other] = app.alternatives;
    const before = await app.read();
    const build: PcBuild = { ...before.build, startingClassId: ID,
      classes: [{ id: ID, hitDie: 10, level: 1, origin: pcBuildOrigin(first) }], levels: [{ level: 1, classId: ID, spells: [] }] };
    const one = await app.saved([app.asks({ ...before, build }, first)], { build });
    const pair = add(one.build, pcBuildOrigin(other));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, one.revisions.build + 1));
    expect((await app.unchanged()).after.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, other.id]);
    const single = await app.saved([], { build: one.build });
    const custom = await app.saved([], { build: add(single.build, { name: "Death Knight" }) });
    expect(custom.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, undefined]);
    const kept = await app.saved([], { build: single.build });
    await app.save(app.levelTo(kept, first, 2)).expect(200);
    expect((await app.read()).build.classes.map(row => row.level)).toEqual([2]);
  });
});
