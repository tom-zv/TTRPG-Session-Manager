import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

describe.skipIf(!existsSync(pinnedData))("Monk class printings", () => {
  test("a forged name cannot add another Monk track, and the existing class still advances", async () => {
    const t = await pinnedWorld({ throughLevel: 4, classFile: pinnedClasses(["monk", "XPHB"], ["monk", "WoW"], ["monk", "PHB"]) });
    const { rows } = (await asToken(t.http.get(
      `/api/dnd5e/pc-options?campaignId=${t.campaign.id}&kind=class&limit=100`), t.owner.token).expect(200)).body as PcCatalogPage;
    const monk = (book: string) => t.detail(rows.find(row => row.name === "Monk" && row.source === book)!.id);
    const first = await monk("XPHB");
    await t.save(t.levelTo(await t.read(), first, 3)).expect(200);
    const before = await t.read();
    const id = "second" as PcClassId;
    const add = (catalogId: number): PcBuild => ({
      ...before.build,
      classes: [...before.build.classes, { id, hitDie: 8, level: 1, origin: { name: "Another class", catalogId, choices: [] } }],
      levels: [...before.build.levels!, { level: 4, classId: id, spells: [] }],
    });
    for (const book of ["WoW", "PHB"]) {
      const errors = await t.refused([], { build: add((await monk(book)).id) });
      expect(errors).toContain("Continue the existing Monk instead of adding a second printing.");
    }
    await t.save(t.levelTo(before, first, 4)).expect(200);
    expect((await t.read()).build.classes.map(row => row.level)).toEqual([4]);
  });
});
