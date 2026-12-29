import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

describe.skipIf(!existsSync(pinnedData))("Artificer class printings", () => {
  test.each([["TCE", "EFA"], ["EFA", "TCE"]])("the %s Artificer advances without taking a separate %s progression", async (held, other) => {
    const t = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["artificer", "EFA"], ["artificer", "TCE"]) });
    const { rows } = (await asToken(t.http.get(
      `/api/dnd5e/pc-options?campaignId=${t.campaign.id}&kind=class&limit=100`), t.owner.token).expect(200)).body as PcCatalogPage;
    const printed = (book: string) => rows.find(row => row.name === "Artificer" && row.source === book)!;
    const first = await t.detail(printed(held).id);
    await t.save(t.levelTo(await t.read(), first, 1)).expect(200);
    const before = await t.read();
    const id = "other-book" as PcClassId;
    const build: PcBuild = {
      ...before.build,
      classes: [...before.build.classes, { id, hitDie: 8, level: 1, origin: { name: "Tampered", catalogId: printed(other).id, choices: [] } }],
      levels: [...before.build.levels!, { level: 2, classId: id, spells: [] }],
    };
    const errors = await t.refused([], { build });
    expect(errors).toContain("Continue the existing Artificer. Both books describe the same class.");
    expect((await t.read()).revisions).toEqual(before.revisions);
    await t.save(t.levelTo(before, first, 2)).expect(200);
    expect((await t.read()).build.classes.map(row => [row.origin.book, row.level])).toEqual([[held, 2]]);
  });
});
