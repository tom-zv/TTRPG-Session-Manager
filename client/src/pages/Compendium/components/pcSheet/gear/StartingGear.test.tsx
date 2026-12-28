import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcClassId, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { LooseEnds } from "../build/LooseEnds.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { newPc, persistentContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(390);
  installLayoutApis();
});

const paladin = catalogOption({
  name: "Paladin", id: 714, source: "XPHB", kind: "class", edition: "2024", revision: 3, origin: "imported",
  metadata: { equipmentSuggestions: [
    { name: "holy symbol", source: "xphb", group: "A" },
    { name: "javelin", quantity: 6, source: "xphb", group: "A" },
    { kind: "text", label: "9 GP", group: "A" }, { kind: "text", label: "150 GP", group: "B" },
  ] },
});
const wanderer = catalogOption({
  name: "Mist Wanderer", id: 715, source: "RHW", kind: "background", edition: "2024", revision: 2, origin: "imported",
  metadata: { equipmentSuggestions: [
    { name: "oil", source: "xphb", displayName: "Oil (5 flasks)", group: "a" },
    { kind: "text", label: "30 GP", group: "a" }, { kind: "text", label: "50 GP", group: "b" },
  ] },
});
const first = "paladin" as PcClassId;
const sheet = reprojectSheet(newPc, {
  context: persistentContext({ commands: ["startingGear"] }),
  build: { ...newPc.build, classes: [
    { id: first, level: 1, hitDie: 10, origin: { name: paladin.name, book: paladin.source, catalogId: paladin.id, choices: [] } },
  ], background: { name: wanderer.name, book: wanderer.source, catalogId: wanderer.id, choices: [] } },
  inventory: [],
});

function show(start: PcSheet = sheet, options = [paladin, wanderer]) {
  const { adapter } = createFakeCatalog({ options });
  let id = 0;
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>, {
      sheet: start, run: (command, current) => {
        const result = applyPcSheetCommand(current, command, {
          startingGear: { options: new Map(options.map(option => [option.id, option])), items: [] },
          newRowId: () => `new-${++id}` as PcInventoryRow["rowId"],
        });
        if (!result.ok) throw new Error(JSON.stringify(result.issue));
        return { kind: "ok", sheet: reprojectSheet(current, {
          play: result.change.play, inventory: result.change.items ?? current.inventory.items, revisions: result.revisions,
        }) };
      },
    });
  return recorder;
}

const button = (name: string) => screen.getByRole("button", { name });
const group = (name: RegExp) => within(screen.getByRole("group", { name }));

test("a saved first class and background keep separate decisions even after the first items arrive", async () => {
  const user = userEvent.setup();
  const recorder = show();
  await user.click(await screen.findByRole("button", { name: "Choose starting gear" }));
  expect(screen.getByText(/return to Gear before you reach level 2/)).toBeVisible();
  await user.click(button("Decide later"));
  expect(recorder.runs).toHaveLength(0);
  await user.click(button("Choose starting gear"));
  expect(button("Review choices")).toBeDisabled();
  await user.click(group(/First class/).getByLabelText("Equipment"));
  expect(button("Review choices")).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Holy Symbol" }), "Emblem");
  await user.click(button("Review choices"));
  expect(screen.getByText("Paladin · Emblem, 6 × Javelin, 9 GP")).toBeVisible();
  await user.click(button("Cancel"));
  expect(recorder.runs).toHaveLength(0);
  await user.click(button("Review choices"));
  await user.click(button("Confirm starting gear"));
  expect(recorder.runs).toEqual([{ kind: "startingGear", expected: sheet.revisions, choices: {
    firstClass: { optionId: 714, revision: 3, choice: "equipment", answers: [{ key: "item-0", value: "Emblem" }] },
  } }]);
  expect(screen.queryByText("Paladin")).not.toBeInTheDocument();
  expect(screen.getByText("A: 5 × Oil, 30 GP")).toBeVisible();
  await user.click(button("Choose starting gear"));
  expect(screen.getByText("First class · Equipment received")).toBeVisible();
  await user.click(group(/Background/).getByLabelText("Already handled"));
  await user.click(group(/trinket/).getByLabelText("Record a d100 roll"));
  expect(button("Review choices")).toBeDisabled();
  await user.type(screen.getByRole("spinbutton"), "100");
  expect(screen.getByText("Hero’s funeral urn")).toBeVisible();
  await user.click(button("Review choices"));
  await user.click(button("Confirm starting gear"));
  expect(recorder.runs[1]).toMatchObject({ choices: { background: { choice: "manual" }, trinket: { roll: 100 } } });
  expect(screen.queryByText("Starting gear")).not.toBeInTheDocument();
});

test("a gold-only decision clears its reminder even with no inventory rows", async () => {
  const user = userEvent.setup();
  const recorder = show();
  await user.click(await screen.findByRole("button", { name: "Choose starting gear" }));
  await user.click(group(/Background/).getByLabelText("50 GP"));
  await user.click(button("Review choices"));
  await user.click(button("Confirm starting gear"));
  expect(recorder.runs).toMatchObject([{ choices: { background: { choice: "gold" } } }]);
  expect(screen.queryByText("Mist Wanderer")).not.toBeInTheDocument();
  expect(screen.getByText("Paladin")).toBeVisible();
});

test("a reader sees suggestions without a command", async () => {
  show(reprojectSheet(sheet, { context: persistentContext({ commands: [] }) }));
  expect(await screen.findByText("Mist Wanderer")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Choose starting gear" })).not.toBeInTheDocument();
});

test("the Fighter's three printed packages are one choice each, and one is recorded", async () => {
  const user = userEvent.setup();
  const fighter = catalogOption({
    name: "Fighter", id: 716, source: "XPHB", kind: "class", edition: "2024", revision: 1, origin: "imported",
    metadata: { equipmentSuggestions: [
      { name: "javelin", quantity: 8, source: "xphb", group: "A" }, { kind: "text", label: "4 GP", group: "A" },
      { name: "longbow", source: "xphb", group: "B" }, { kind: "text", label: "11 GP", group: "B" },
      { kind: "text", label: "155 GP", group: "C" },
    ] },
  });
  const recorder = show(reprojectSheet(sheet, { build: { ...sheet.build, background: undefined, classes: [
    { id: first, level: 1, hitDie: 10, origin: { name: "Fighter", book: "XPHB", catalogId: 716, choices: [] } },
  ] } }), [fighter]);
  await user.click(await screen.findByRole("button", { name: "Choose starting gear" }));
  const choices = group(/First class/);
  expect(choices.queryByLabelText("Equipment")).not.toBeInTheDocument();
  expect(choices.getByLabelText("A · 8 × Javelin, 4 GP")).toBeVisible();
  expect(choices.getByLabelText("C · 155 GP")).toBeVisible();
  await user.click(choices.getByLabelText("B · Longbow, 11 GP"));
  expect(screen.getByText("Add to Gear · Longbow, 11 GP")).toBeVisible();
  await user.click(button("Review choices"));
  await user.click(button("Confirm starting gear"));
  expect(recorder.runs[0]).toMatchObject({ choices: { firstClass: { choice: "equipment", answers: [{ key: "pack-0", value: "B" }] } } });
});
