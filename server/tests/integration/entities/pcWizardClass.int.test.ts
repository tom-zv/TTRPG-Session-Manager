import { describe, expect, test } from "vitest";
import type { PcBuild, PcClassId, PcBuildOrigin } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { hasWizard } from "../../support/wizard.js";

const other = "second" as PcClassId;
const second = (build: PcBuild, origin: PcBuildOrigin): PcBuild => ({
  ...build, classes: [...build.classes, { id: other, level: 1, hitDie: 6, origin }],
  levels: [...build.levels!, { level: 2, classId: other, spells: [] }],
});

async function start(name: string) {
  const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["wizard", "XPHB"], ["mage", "WoW"]) });
  const first = await app.option("class", name);
  const before = await app.read();
  const build = before.build;
  build.startingClassId = ID;
  build.classes = [{ id: ID, level: 1, hitDie: 6, origin: pcBuildOrigin(first) }];
  build.levels = [{ level: 1, classId: ID, spells: [] }];
  const sheet = await app.saved([app.asks(before, first)], { build, entity: { abilityScores: { ...before.entity.abilityScores, int: 16 } } });
  return { app, first, sheet };
}

describe.skipIf(!hasWizard)("WoW Mage uses the same class as the revised Wizard", () => {
  test.each([["Mage", "Wizard"], ["Wizard", "Mage"]])("a %s advances but cannot also take %s under a false name", async (name, alternative) => {
    const { app, first, sheet } = await start(name);
    const linked = await app.option("class", alternative);
    const build = second(sheet.build, { name: "Other", catalogId: linked.id, choices: [] });
    expect(await app.refused([], { build })).toContain("Continue the existing Wizard instead of adding a second printing.");
    await app.save(app.levelTo(sheet, first, 2)).expect(200);
    expect((await app.read()).build.classes.map(row => [row.origin.name, row.level])).toEqual([[name, 2]]);
  });

  test("a previously saved pair can stay, lose one printing and add a custom namesake", async () => {
    const { app, first, sheet } = await start("Wizard");
    const pair = second(sheet.build, pcBuildOrigin(await app.option("class", "Mage")));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, sheet.revisions.build + 1));
    expect((await app.unchanged()).after.build.classes.map(row => row.origin.name)).toEqual(["Wizard", "Mage"]);
    const single = await app.saved([], { build: sheet.build });
    expect(single.build.classes.map(row => row.origin.catalogId)).toEqual([first.id]);
    const custom = await app.saved([], { build: second(single.build, { name: "Mage" }) });
    expect(custom.build.classes.map(row => row.origin.catalogId)).toEqual([first.id, undefined]);
  });
});
