import type { RuleResolveRequest } from "shared/DTO/dnd5eLibrary/types.js";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature } from "shared/DTO/pcSheets/types.js";
import { pcCatalogParagraphs } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { catalogOption } from "../pcSheet/testSupport/catalogFixtures.js";
import { nerisVoss } from "../pcSheet/testSupport/fixtures.js";
import { renderSheet } from "../pcSheet/testSupport/renderSheet.js";
import { OptionPreview } from "../pcSheet/features/OptionLibrary.js";
import { FeatureDetail, FeaturePreview, splitRunIn } from "../pcSheet/play/FeaturePreview.js";
import { LinkedText } from "./LinkedText.js";

// An option's block text (lists, captioned tables, sourced links) in the four places that read it.

const sections = [
  { title: "Elixirs", text: "Experimental Elixir\n| 1d6 | Effect |\n| 1 | Healing from {@item Vial|XPHB}. |" },
  { title: "Tinker's Magic", text: "- {@item Bell|XPHB}\n- Candle" },
  { title: "Swim", text: "You have a swimming speed." },
];
const detail: PcCatalogOptionDetail = catalogOption({
  id: 5, kind: "classFeature", name: "Alchemy", source: "EFA", origin: "imported", sections,
});

const feature: PcFeature = {
  id: "feature:alchemy" as PcFeature["id"], name: "Alchemy", category: "class", source: { name: "Artificer" }, choices: [],
  paragraphs: pcCatalogParagraphs(detail),
};

/** The text shows the blocks, never the format they are written in. */
function expectBlocks(root: HTMLElement) {
  const table = within(root).getByRole("table", { name: "Experimental Elixir" });
  expect(within(table).getByRole("columnheader", { name: "Effect" })).toBeInTheDocument();
  expect(table.parentElement).toHaveClass(/tableWrap/);
  expect(within(root).getAllByRole("listitem").map(item => item.textContent)).toEqual(expect.arrayContaining(["Bell", "Candle"]));
  expect(root.textContent).not.toMatch(/\||\*\*|\{@|- Candle/);
  return table;
}

const signedIn = () => ({ user: testUser({ id: 1, isGm: true }), campaigns: [testCampaign()] });

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

test("a title runs into a paragraph and stands above a list or table, and an older run-in still splits", () => {
  const [table, list, swim] = pcCatalogParagraphs(detail);
  expect(table).toBe(`Elixirs.\n\n${sections[0].text}`);
  expect(list).toBe(`Tinker's Magic.\n\n${sections[1].text}`);
  expect(swim).toBe("Swim. You have a swimming speed.");
  expect(splitRunIn(list)).toEqual({ title: "Tinker's Magic", body: sections[1].text });
  expect(splitRunIn(swim)).toEqual({ title: "Swim", body: "You have a swimming speed." });
  expect(splitRunIn("Experimental Elixir\n| 1d6 | Effect |")).toBeNull();
});

test("the Compendium detail shows the blocks", () => {
  renderWithProviders(<OptionPreview detail={detail} />, signedIn());
  expect(expectBlocks(screen.getByRole("article", { name: "Alchemy" }))).toBeInTheDocument();
});

test("the link preview shows the blocks without links", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/dnd5e/pc-options/resolve", () => json({ results: [{ ref: { name: "Alchemy" }, option: detail }] })),
    http.get("/api/dnd5e/pc-options/:id", () => json(detail)),
  );
  renderWithProviders(<LinkedText text="See {@option Alchemy|EFA|classFeature}." />, signedIn());
  await user.hover(await screen.findByRole("button", { name: "Alchemy" }));
  const preview = await screen.findByRole("dialog", { name: "Alchemy" });
  await within(preview).findByRole("table");
  expectBlocks(preview);
  expect(within(preview).queryByRole("button", { name: "Vial" })).not.toBeInTheDocument();
});

test.each([
  ["the sheet's full feature", () => <FeatureDetail full feature={feature} />],
  ["the Play preview", () => <FeaturePreview feature={feature} />],
])("%s shows the blocks of a kept copy", (_name, element) => {
  const { container } = renderSheet(element(), { sheet: nerisVoss, providers: signedIn() });
  expect(expectBlocks(container)).toBeInTheDocument();
});

test("a full feature looks its mentions up once, and links every paragraph and choice", async () => {
  const asked: unknown[] = [];
  server.use(http.post("/api/dnd5e/rules/resolve", async ({ request }) => {
    const { refs } = await request.json() as RuleResolveRequest;
    asked.push(refs.map(ref => ref.name));
    return json({ results: refs.map(ref => ({ ref, rule: { ...ref, body: "Printed." } })) });
  }));
  const linked: PcFeature = {
    ...feature,
    paragraphs: ["Take the {@rule Dash|XPHB|action} action.", "| Way |\n| {@rule Difficult Terrain|XPHB|term} |"],
    choices: [{ key: "k", selections: [{ key: "s", label: "Sure", paragraphs: ["While {@condition prone|XPHB|Prone}."] }] }],
  };
  renderSheet(<FeatureDetail full feature={linked} />, { sheet: nerisVoss, providers: signedIn() });
  for (const name of ["Dash", "Difficult Terrain", "Prone"]) expect(await screen.findByRole("button", { name })).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toHaveLength(3);
});
