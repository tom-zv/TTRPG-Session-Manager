import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { catalogNeris, NERIS_IDS, nerisVoss, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { FeaturesTab, type FeaturesTabProps } from "./FeaturesTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function renderFeatures(props: Partial<FeaturesTabProps> & { layout?: PcSheetLayout } = {}, sheet = nerisVoss) {
  const catalog = createFakeCatalog();
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <FeaturesTab layout="wide" {...props} />
    </PcCatalogAdapterContext.Provider>,
    { sheet },
  );
  return { ...result, catalog };
}

const acquiredList = () => screen.getByRole("list", { name: "Acquired features" });
const rowNames = () => within(acquiredList()).getAllByRole("button").map(button => within(button).getByText(/./, { selector: "span:first-child" }).textContent);

describe("Acquired reader", () => {
  test("searching 'cunning' narrows the list to Magical Cunning", async () => {
    const user = userEvent.setup();
    renderFeatures();
    expect(rowNames().length).toBeGreaterThan(5);
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "cunning");
    expect(rowNames()).toEqual(["Magical Cunning"]);
  });

  test("the category filter keeps only that category", async () => {
    const user = userEvent.setup();
    renderFeatures();
    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), "Species");
    expect(rowNames()).toEqual(["Elven Lineage", "Fey Ancestry"]);
  });

  test("a focus target selects that grant and its detail shows the full text and choices", () => {
    renderFeatures({ focus: { grantId: NERIS_IDS.magicInitiate } });
    const row = within(acquiredList()).getByRole("button", { name: /Magic Initiate \(Wizard\)/ });
    expect(row).toHaveAttribute("aria-current", "true");
    const detail = screen.getByRole("article", { name: "Magic Initiate (Wizard)" });
    expect(detail).toHaveTextContent("You learn two Wizard cantrips and one level 1 Wizard spell");
    expect(within(detail).getByText("Find Familiar")).toBeInTheDocument();
  });

  test("at compact width a row opens its detail in place and Back returns focus to that row", async () => {
    const user = userEvent.setup();
    renderFeatures({ layout: "compact" });
    await user.click(within(acquiredList()).getByRole("button", { name: /Fey Ancestry/ }));
    expect(screen.queryByRole("list", { name: "Acquired features" })).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Fey Ancestry" })).toHaveTextContent("Advantage on saving throws");

    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(within(acquiredList()).getByRole("button", { name: /Fey Ancestry/ })).toHaveFocus();
  });

  test("a grant whose catalog link was redacted says the entry is hidden and still shows the kept text", async () => {
    const user = userEvent.setup();
    renderFeatures({}, catalogNeris);
    await user.click(within(acquiredList()).getByRole("button", { name: /Shadow Pact/ }));
    const detail = screen.getByRole("article", { name: "Shadow Pact" });
    expect(detail).toHaveTextContent("Catalog entry hidden");
    expect(detail).toHaveTextContent("step into dim light and reappear");

    await user.click(within(acquiredList()).getByRole("button", { name: /Acolyte/ }));
    expect(screen.getByRole("article", { name: "Acolyte" })).not.toHaveTextContent("Catalog entry hidden");
  });

  test("Rename sends one build change that touches only that grant", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } });
    await user.click(screen.getByRole("button", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "New name" });
    await user.clear(input);
    await user.type(input, "Pact Rite");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    expect(recorder.saves).toHaveLength(1);
    const [save] = recorder.saves;
    expect(save.expectedRevision).toBe(nerisVoss.revisions.build);
    const renamed = save.build.features.find(grant => grant.id === NERIS_IDS.magicalCunning);
    expect(renamed?.name).toBe("Pact Rite");
    expect(renamed?.poolIds).toEqual([NERIS_IDS.magicalCunningPool]);
    const others = (build: PcBuild) => build.features.filter(grant => grant.id !== NERIS_IDS.magicalCunning);
    expect(others(save.build)).toEqual(others(nerisVoss.build));
    expect(save.build.pools).toEqual(nerisVoss.build.pools);
    expect(await screen.findByRole("article", { name: "Pact Rite" })).toBeInTheDocument();
  });

  test("a read-only viewer gets no editor actions and no Add custom view", async () => {
    renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } }, reprojectSheet(nerisVoss, { context: readOnlyContext() }));
    expect(screen.queryByRole("button", { name: "Rename" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add custom" })).not.toBeInTheDocument();
  });

  test("Training & proficiencies is part of the acquired reader", () => {
    renderFeatures({ layout: "compact" });
    const training = screen.getByRole("region", { name: "Training & proficiencies" });
    expect(training).toHaveTextContent("Calligrapher's Supplies");
  });
});

describe("Custom feature", () => {
  test("saving sends one build change with the name, text and uses, and never calls the catalog", async () => {
    const user = userEvent.setup();
    const { recorder, catalog } = renderFeatures();
    await user.click(screen.getByRole("button", { name: "Add custom" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ember Tattoo");
    await user.type(screen.getByRole("textbox", { name: "Rules text" }), "Glows when fiends are near.{Enter}{Enter}Shed dim light at will.");
    await user.click(screen.getByRole("checkbox", { name: "Track uses" }));
    const uses = screen.getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Recovers on" }), "Short rest");
    await user.click(screen.getByRole("button", { name: "Add feature" }));

    expect(recorder.saves).toHaveLength(1);
    const { build } = recorder.saves[0];
    const added = build.features.find(grant => grant.name === "Ember Tattoo");
    expect(added).toMatchObject({ category: "other", paragraphs: ["Glows when fiends are near.", "Shed dim light at will."], source: { name: "Custom" } });
    expect(added?.source.catalogId).toBeUndefined();
    const pool = build.pools.find(entry => added?.poolIds?.includes(entry.id));
    expect(pool).toMatchObject({ capacity: 2, recovery: [{ on: "short", kind: "all" }] });
    expect(catalog.calls).toEqual({ searches: [], details: [], spellSearches: [], spellDetails: [], creates: [], updates: [], visibility: [] });
    // The new grant opens in the reader.
    expect(await screen.findByRole("article", { name: "Ember Tattoo" })).toBeInTheDocument();
  });

  test("an empty name is rejected before anything is sent", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await user.click(screen.getByRole("button", { name: "Add custom" }));
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    expect(screen.getByText("Enter a name.")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
  });
});
