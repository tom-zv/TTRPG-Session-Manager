import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import type { PcClassId, PcFeatureId, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { newPc, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { levelGains } from "./levelGains.js";
import { BuildView } from "./BuildView.js";

const hero = catalogOption({ id: 31, kind: "class", origin: "imported", name: "Demon Hunter", source: "WoW",
  metadata: { hitDie: { count: 1, faces: 10 }, subclassEntryLevel: 3 } });
const direct = catalogOption({ id: 32, kind: "subclass", parent: hero, origin: "imported", name: "Demon Hunter",
  source: "WoW", level: 3, metadata: {
    groups: [{ id: "spell-package", label: "Spell package", alternatives: [
      { id: "havoc", label: "Havoc", textOnly: true }, { id: "vengeance", label: "Vengeance", textOnly: true },
    ] }],
  } });
const button = (name: string) => screen.findByRole("button", { name });
let nextId = 88600;
const blank = () => reprojectSheet(newPc, { entity: { ...newPc.entity, templateId: ++nextId } });

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

test("finished levels show each increase in the Soul Fragments maximum once", () => {
  const classId = "hero" as PcClassId;
  const source = pcBuildOrigin(hero);
  const sheet = reprojectSheet(newPc, {
    entity: { ...newPc.entity, abilityScores: { ...newPc.entity.abilityScores, wis: 16 } },
    build: { ...newPc.build, classes: [{ id: classId, level: 17, hitDie: 10, origin: source, subclass: pcBuildOrigin(direct) }],
      pools: [{ id: "fragments" as PcManualPoolId, resourceKey: "soul-fragments", label: "Soul Fragments", source, recovery: [],
        capacity: 0, scaling: { kind: "formula", classId, by: "proficiency", factor: 0, ability: "wis", minimum: 1,
          bonusByClassLevel: Array.from({ length: 17 }, (_, i) => i < 12 ? 0 : i < 16 ? 1 : 2) } }] },
  });
  const gains = (level: number) => levelGains(sheet, classId, level, level);
  expect(gains(13)).toEqual(["Soul Fragments 3 → 4"]);
  expect(gains(16)).toEqual([]);
  expect(gains(17)).toEqual(["Soul Fragments 4 → 5"]);
});

test("a class counter is not named again on the level whose feature brings it", () => {
  const classId = "cleric" as PcClassId, pool = "channel" as PcManualPoolId;
  const sheet = reprojectSheet(newPc, { build: { ...newPc.build,
    classes: [{ id: classId, origin: { name: "Cleric", catalogId: 41, choices: [] }, level: 6, hitDie: 8 }],
    features: [{ id: "channel-divinity" as PcFeatureId, classId, acquiredAtLevel: 2, source: { name: "Channel Divinity", catalogId: 42 }, name: "Channel Divinity", category: "class", paragraphs: [], choices: [], poolIds: [pool] }],
    pools: [{ id: pool, label: "Channel Divinity", source: { name: "Cleric", catalogId: 41 }, recovery: [], capacity: 0,
      scaling: { kind: "table", by: "classLevel", classId, table: Array.from({ length: 20 }, (_, level) => level < 1 ? 0 : level < 5 ? 2 : 3) } }],
  } });
  expect([2, 6].map(level => levelGains(sheet, classId, level, level))).toEqual([[], ["Channel Divinity 2 → 3"]]);
});

test("Healing Light Dice first grow after the feature is acquired, even with a different counter name", () => {
  const classId = "warlock" as PcClassId;
  const source = { name: "Healing Light", catalogId: 37 };
  const sheet = reprojectSheet(newPc, { build: { ...newPc.build,
    classes: [{ id: classId, origin: { name: "Warlock" }, level: 4, hitDie: 8 }],
    features: [{ id: "light" as PcFeatureId, classId, acquiredAtLevel: 3, source, name: source.name, category: "subclass", paragraphs: [], choices: [] }],
    pools: [{ id: "light-dice" as PcManualPoolId, label: "Healing Light Dice", source, recovery: [], capacity: 0,
      scaling: { kind: "formula", classId, by: "classLevel", factor: 1, plus: 1 } }],
  } });
  expect([2, 3, 4].map(level => levelGains(sheet, classId, level, level))).toEqual([[], [], ["Healing Light Dice 4 → 5"]]);
});

async function start(available: number, mode: "ready" | "missing" | "stale" | "class" | "subclass" = "ready") {
  const user = userEvent.setup();
  const sheet = withGrantedLevel(blank(), available);
  const edited = { origin: "edited", demonHunter: true } as const;
  const parent = mode === "class" ? { ...hero, ...edited } : hero;
  const child = mode === "subclass" ? { ...direct, ...edited } : { ...direct, parent };
  const catalog = createFakeCatalog({ options: [parent, { ...direct, id: 28, origin: "edited" },
    { ...direct, id: 29, origin: "homebrew" }, { ...direct, id: 30, name: "Demon Hunter Copy" },
    ...(mode === "missing" ? [] : [child])] });
  if (mode === "stale") {
    const search = catalog.adapter.useSearch;
    let stale = true;
    catalog.adapter.useSearch = (query, settings) => {
      const result = search(query, settings);
      if (!stale || query.parentId !== hero.id || !result.data) return result;
      return { ...result, data: { ...result.data, rows: [{ ...direct, parent: { ...hero, id: 900 } }] },
        retry: () => {
          stale = false;
          catalog.update(rows => rows);
        } };
    };
  }
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
    <BuildView onClose={() => {}} layout="wide" />
  </PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(await button("Level 1"));
  await user.click(await button("Choose a class…"));
  await user.click(await screen.findByRole("option", { name: /^Demon Hunter\b/ }));
  await user.click(await button("Select Demon Hunter"));
  return { user, recorder };
}

test.each([2, 3])("with %i levels available Build confirms only the fixed subclass at level 1", async available => {
  const { user, recorder } = await start(available);
  const confirm = await button("Confirm Level 1");
  expect(screen.getByText("Demon Hunter · fixed")).toBeVisible();
  expect(screen.getByText(/Soul Fragments/)).toHaveTextContent(/counter.*restore.*death/i);
  expect(screen.getByText(/Soul Fragments/)).not.toHaveTextContent(/raise.*maximum/i);
  expect(screen.queryByRole("button", { name: "Spell package" })).toBeNull();
  const approve = screen.queryByRole("checkbox", { name: /My DM approved/ });
  if (available < 3) {
    expect(confirm).toBeDisabled();
    await user.click(approve!);
  } else expect(approve).toBeNull();
  await user.click(confirm);
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  const [save] = recorder.saves;
  expect(save.earlyDemonHunter).toBe(available < 3 ? true : undefined);
  expect(save.paladinOath).toBeUndefined();
  expect(save.build.classes).toMatchObject([{ level: 1, subclass: { catalogId: direct.id, choices: [] } }]);
});

test.each(["class", "subclass"] as const)("a GM edit to the %s keeps the fixed link and permission prompt", async kind => {
  const { user, recorder } = await start(1, kind);
  const confirm = await button("Confirm Level 1");
  expect(confirm).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Spell package" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /My DM approved/ }));
  await user.click(confirm);
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0]).toMatchObject({ earlyDemonHunter: true,
    build: { classes: [{ subclass: { catalogId: direct.id, choices: [] } }] } });
});

test("Build blocks a missing direct printing even with an edited namesake, similar import and homebrew child", async () => {
  await start(3, "missing");
  expect(await button("Confirm Level 1")).toBeDisabled();
  expect(await button("Retry subclass")).toBeEnabled();
});

test("a stale search under a different parent blocks confirmation until Retry finds the direct link", async () => {
  const { user, recorder } = await start(3, "stale");
  expect(await button("Confirm Level 1")).toBeDisabled();
  await user.click(await button("Retry subclass"));
  expect(await button("Confirm Level 1")).toBeEnabled();
  expect(recorder.saves).toEqual([]);
});

test("a held Demon Hunter shows the fixed choice at 1 and asks for its spell column only at 3", async () => {
  const user = userEvent.setup();
  const sheet = blank();
  const id = "hero" as PcClassId;
  const held = reprojectSheet(sheet, { build: { ...sheet.build, startingClassId: id, classes: [{
    id, level: 2, hitDie: 10, origin: pcBuildOrigin(hero), subclass: pcBuildOrigin(direct),
  }], levels: [1, 2].map(level => ({ classId: id, level, spells: [] })) } });
  const catalog = createFakeCatalog({ options: [hero, direct] });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
    <BuildView onClose={() => {}} layout="wide" />
  </PcCatalogAdapterContext.Provider>, { sheet: withGrantedLevel(held, 3) });
  await user.click(await button("Level 1"));
  expect(await button("Subclass")).toHaveAccessibleDescription(/Demon Hunter/);
  expect(screen.queryByRole("button", { name: "Change subclass…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Spell package" })).toBeNull();
  await user.click(await button("Level 3"));
  expect(await button("Spell package")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Subclass" })).toBeNull();
});
