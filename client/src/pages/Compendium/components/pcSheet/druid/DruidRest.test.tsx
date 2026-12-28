import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { druidFixture, id, run, src, summonerFixture, use } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { guardianWolf, withHide } from "shared/domain/encounters/dnd5e/pcDruid/guardian.testSupport.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetFrame } from "../PcSheetFrame.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const button = (name: string) => screen.getByRole("button", { name });
const preview = () => within(screen.getByRole("region", { name: "Changes" }));

test("Short Rest names a departing dinosaur and Tree of Life, but retains Innervate until a Long Rest", async () => {
  const user = userEvent.setup();
  const ready = summonerFixture(druidFixture(20, "moon", { warcraft: true }));
  const tree = use(use(ready, { kind: "receiveInnervate", confirmed: true }), { kind: "tree", spellId: id("tree"), slot: "slot:8" });
  const sheet = run({ ...tree, druidCalls: ready.druidCalls }, { kind: "cast", sourceId: src, spellId: id("dinosaur"),
    druidChoice: 2, payment: { kind: "slot", poolId: "slot:7" } });
  renderSheet(<PcSheetFrame layout="compact" tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(button("Short rest"));
  expect(preview().getByText("Summon Dinosaur")).toBeVisible();
  expect(preview().getByText("Tree of Life")).toBeVisible();
  expect(preview().queryByText(/Innervate/)).toBeNull();
  await user.click(button("Finish short rest"));
  expect(screen.queryByRole("button", { name: /Summon Dinosaur ·/ })).toBeNull();
  await user.click(button("Long rest"));
  expect(preview().getByText("Innervate ends")).toBeVisible();
  expect(preview().getByText("1 unused level 4 slot")).toBeVisible();
});

test("the Polymorph preview tracks the chosen dawn and restores a longer Wild Shape after a short rest", async () => {
  const user = userEvent.setup();
  const sheet = use(withHide(3, druidFixture(20)), { kind: "shape", form: 0, worn: ["hide"] });
  const result = applyPcSheetCommand(sheet, {
    kind: "druid", action: { kind: "guardian", rowId: "hide", inventoryRevision: sheet.revisions.inventory, beastId: 8 },
    expected: sheet.revisions,
  }, { druidBeasts: new Map([[8, guardianWolf]]) });
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  const active = reprojectSheet(sheet, { play: result.change.play, revisions: result.revisions });
  renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet: active });
  await user.click(button("Short rest"));
  expect(preview().getByText("Polymorph ends")).toBeVisible();
  expect(preview().getByText("Wild Shape resumes")).toBeVisible();
  expect(preview().getByText("9 h")).toBeVisible();
  await user.click(button("Cancel"));
  await user.click(button("Long rest"));
  expect(preview().getByText("Wild Shape ends")).toBeVisible();
  expect(preview().getByText("Feral Guardian · Polymorph")).toBeVisible();
  expect(preview().getAllByText(/Feral Guardian/)).toHaveLength(1);
  await user.click(screen.getByLabelText("The rest lasts past dawn"));
  expect(preview().queryByText(/Feral Guardian/)).toBeNull();
});
