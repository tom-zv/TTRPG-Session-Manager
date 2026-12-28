import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { FeaturesTab } from "./FeaturesTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const feature = (id: string, name: string, category: PcFeature["category"]): PcFeature => ({
  id: id as PcFeatureId, name, source: { name: "Custom" }, category, choices: [], paragraphs: [],
});

test("a class table's placeholder row waits with the hidden features, where it can still be opened and removed", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(emptyCaster, { build: { ...emptyCaster.build, features: [
    feature("feature-marker", "Subclass Feature", "subclass"),
    feature("feature-surge", "Action Surge", "class"),
    // Typed by the player under a name that only looks like a marker: theirs stays in the reading.
    feature("feature-own", "My old subclass", "other"),
  ] } });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
    { sheet },
  );
  const list = within(screen.getByRole("list", { name: /Acquired features$/ }));
  expect(list.getByRole("button", { name: "Action Surge" })).toBeVisible();
  expect(list.getByRole("button", { name: "My old subclass" })).toBeVisible();
  expect(list.queryByRole("button", { name: "Subclass Feature" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Hidden features (1)" }));
  await user.click(list.getByRole("button", { name: "Subclass Feature" }));
  await user.click(within(screen.getByRole("dialog", { name: "Subclass Feature" })).getByRole("button", { name: "Open full feature" }));
  await user.click(screen.getByRole("button", { name: "Edit feature" }));
  await user.click(await screen.findByRole("button", { name: "Remove feature" }));
  await user.click(within(screen.getByRole("group", { name: "Remove Subclass Feature" })).getByRole("button", { name: "Remove Subclass Feature" }));
  expect(recorder.saves.at(-1)?.build.features.map(entry => entry.name)).toEqual(["Action Surge", "My old subclass"]);
});
