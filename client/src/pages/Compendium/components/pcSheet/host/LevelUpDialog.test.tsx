import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { RUNE_IDS, runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { LevelUpButton } from "./LevelUpDialog.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

function renderLevelUp(options: Partial<Parameters<typeof renderSheet>[1]> = {}) {
  const catalog = createFakeCatalog({ options: runeguardCatalog() });
  const rendered = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><LevelUpButton /></PcCatalogAdapterContext.Provider>,
    { sheet: runeguardTamsin, ...options },
  );
  return { ...rendered, catalog };
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Level up" }));
  return within(await screen.findByRole("dialog", { name: "Level up Tamsin Reed" }));
}

test("level 3 → 4 sends only the new level's keys, the level and the hit points", async () => {
  const user = userEvent.setup();
  const { recorder } = renderLevelUp();
  const dialog = await openDialog(user);

  const plan = within(dialog.getByRole("region", { name: "What Runeguard adds" }));
  expect(plan.getByRole("checkbox", { name: /Runic Surge/ })).toBeChecked();
  // Held lines read as held and cannot be sent again.
  expect(plan.getByRole("checkbox", { name: /Rune Ward/ })).toBeDisabled();
  expect(plan.getByRole("checkbox", { name: /Rune Charges/ })).toBeDisabled();
  expect(plan.getByRole("checkbox", { name: /Hit Die d12/ })).toBeDisabled();
  expect(dialog.getByText(/Maximum HP 7 → 15/)).toBeVisible();

  await user.click(dialog.getByRole("button", { name: "Level up to Runeguard 4" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  expect(recorder.saves).toHaveLength(1);
  const [save] = recorder.saves;
  expect(save.expectedRevision).toBe(5);
  expect(save.build.classes).toMatchObject([{ id: RUNE_IDS.classId, level: 4, hitDie: 12 }]);
  expect(save.entity).toEqual({ hp: 15 });
  expect(save.acquire).toEqual([
    { optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId, keys: [`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runicSurge}`] },
  ]);
});

test("unticking a new line leaves its key out", async () => {
  const user = userEvent.setup();
  const { recorder } = renderLevelUp();
  const dialog = await openDialog(user);
  await user.click(dialog.getByRole("checkbox", { name: /Runic Surge/ }));
  await user.click(dialog.getByRole("button", { name: "Level up to Runeguard 4" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].acquire).toBeUndefined();
  expect(recorder.saves[0].build.classes[0].level).toBe(4);
});

test("a conflict keeps the answers and the next try sends them against the current build", async () => {
  const user = userEvent.setup();
  let first = true;
  const { recorder } = renderLevelUp({
    saveBuild: (change, current) => {
      if (!first) return saveLocally(current, change);
      first = false;
      return { kind: "conflict", sheet: reprojectSheet(current, { revisions: { ...current.revisions, build: 6 } }), reason: "The character has changed." };
    },
  });
  const dialog = await openDialog(user);
  await user.click(dialog.getByRole("radio", { name: "Roll" }));
  await user.type(dialog.getByRole("spinbutton", { name: "Hit points rolled on a d12" }), "11");
  await user.click(dialog.getByRole("checkbox", { name: /Runic Surge/ }));
  await user.click(dialog.getByRole("button", { name: "Level up to Runeguard 4" }));

  expect(await dialog.findByText(/changed elsewhere/i)).toBeVisible();
  expect(dialog.getByRole("spinbutton", { name: "Hit points rolled on a d12" })).toHaveValue(11);
  expect(dialog.getByRole("checkbox", { name: /Runic Surge/ })).not.toBeChecked();

  await user.click(dialog.getByRole("button", { name: "Level up to Runeguard 4" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[1]).toMatchObject({ expectedRevision: 6, entity: { hp: 19 } });
  expect(recorder.saves[1].acquire).toBeUndefined();
});

test("a custom class with a d20 Hit Die is added at level 1 with that die", async () => {
  const user = userEvent.setup();
  const { recorder } = renderLevelUp();
  const dialog = await openDialog(user);
  await user.click(dialog.getByRole("button", { name: "Add a class…" }));
  const picker = within(await screen.findByRole("dialog", { name: "Add a class" }));
  await user.type(picker.getByRole("combobox", { name: "Search options" }), "Gloomblade");
  await user.click(picker.getByRole("button", { name: "Custom: “Gloomblade”" }));

  await user.selectOptions(dialog.getByRole("combobox", { name: "Hit Die" }), "20");
  await user.click(dialog.getByRole("button", { name: "Level up to Gloomblade 1" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].build.classes[1]).toMatchObject({ origin: { name: "Gloomblade" }, level: 1, hitDie: 20, rules: {} });
  // d20 average 11 + CON 1.
  expect(recorder.saves[0].entity).toEqual({ hp: 19 });
});

test("after a save whose answer was lost, levelling again needs a confirmation", async () => {
  const user = userEvent.setup();
  renderLevelUp({
    saveBuild: (change, current) => ({
      kind: "conflict", reason: "The character has changed.",
      sheet: reprojectSheet(current, { build: change.build, revisions: { ...current.revisions, build: 6 } }),
    }),
  });
  const dialog = await openDialog(user);
  await user.click(dialog.getByRole("button", { name: "Level up to Runeguard 4" }));
  expect(await dialog.findByText(/already level 4/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Level up to Runeguard 5" })).toBeDisabled();
  await user.click(dialog.getByRole("button", { name: "Level up again" }));
  expect(dialog.getByRole("button", { name: "Level up to Runeguard 5" })).toBeEnabled();
});
