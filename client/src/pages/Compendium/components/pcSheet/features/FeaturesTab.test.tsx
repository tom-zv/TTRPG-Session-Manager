import { useState } from "react";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcBuild, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { arcaneStudies, catalogOptions, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
import {
  CATALOG_GRANT_IDS, catalogNeris, heldPicksNeris, NERIS_IDS, nerisVoss, readOnlyContext, reprojectSheet,
} from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { FeaturesTab, type FeaturesTabProps } from "./FeaturesTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function renderFeatures(
  props: Partial<FeaturesTabProps> & { layout?: PcSheetLayout } = {}, sheet = nerisVoss, catalogSetup: FakeCatalogOptions = {},
) {
  const catalog = createFakeCatalog(catalogSetup);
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

  test("selecting a search result keeps the search query when focusGrantId echoes the selection", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    const Harness = () => {
      const [focus, setFocus] = useState<FeaturesTabProps["focus"]>(undefined);
      return (
        <PcCatalogAdapterContext.Provider value={catalog.adapter}>
          <FeaturesTab layout="wide" focus={focus} onFocusChange={setFocus} />
        </PcCatalogAdapterContext.Provider>
      );
    };
    renderSheet(<Harness />, { sheet: nerisVoss });
    const search = screen.getByRole("searchbox", { name: "Search features" });
    await user.type(search, "cunning");
    await user.click(within(acquiredList()).getByRole("button", { name: /Magical Cunning/ }));
    expect(screen.getByRole("searchbox", { name: "Search features" })).toHaveValue("cunning");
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

describe("Editing held choices", () => {
  const held = heldPicksNeris.build.features.find(grant => grant.id === CATALOG_GRANT_IDS.arcaneStudies)!;
  const answer = (key: string) => held.choices.find(choice => choice.key === key);

  test("server-keyed picks read as checked and go back exactly as stored, beside new picks and dropped definitions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures(
      { focus: { grantId: CATALOG_GRANT_IDS.arcaneStudies } }, heldPicksNeris, { options: [...catalogOptions(), arcaneStudies] },
    );
    await user.click(screen.getByRole("button", { name: "Edit choices" }));
    const form = screen.getByRole("form", { name: "Edit choices for Arcane Studies" });

    const traditions = within(form).getByRole("list", { name: "Traditions" });
    expect(within(traditions).getAllByRole("checkbox")).toHaveLength(3);
    expect(within(traditions).getByRole("checkbox", { name: "Magic Initiate (Cleric)" })).toBeChecked();
    const spells = within(form).getByRole("list", { name: "Studied spells" });
    expect(within(spells).getByRole("checkbox", { name: "Fire Bolt" })).toBeChecked();
    expect(within(spells).getByRole("checkbox", { name: "Eldritch Blast" })).toBeChecked();
    // Two of two held: the rest are full, and no held target is listed twice.
    expect(within(spells).getByRole("checkbox", { name: "Magic Missile" })).toBeDisabled();
    expect(within(spells).getAllByRole("checkbox", { name: "Fire Bolt" })).toHaveLength(1);

    // Narrowing the search keeps the held pick that no longer matches, unduplicated.
    await user.type(within(form).getByRole("searchbox", { name: "Search spells" }), "fire");
    expect(within(spells).getAllByRole("checkbox").map(box => box.closest("label")?.textContent)).toEqual(["Eldritch Blast", "Fire Bolt"]);

    await user.click(within(traditions).getByRole("checkbox", { name: "Magic Initiate (Wizard)" }));
    await user.click(within(form).getByRole("button", { name: "Save choices" }));

    expect(recorder.saves).toHaveLength(1);
    const saved = recorder.saves[0].build.features.find(grant => grant.id === CATALOG_GRANT_IDS.arcaneStudies)!;
    expect(saved.choices.map(choice => choice.key)).toEqual(["traditions", "spells", "retired"]);
    expect(saved.choices[0].selections).toEqual([
      answer("traditions")!.selections[0],
      { key: "new-24", label: "Magic Initiate (Wizard)", catalogId: 24 },
    ]);
    expect(saved.choices[1]).toEqual(answer("spells"));
    expect(saved.choices[2]).toEqual(answer("retired"));
  });
});

describe("Configure uses", () => {
  test("the chosen pool changes only its capacity, keeping partial recovery and the grant that shares it", async () => {
    const user = userEvent.setup();
    const wardPool = "pool-ward" as PcManualPoolId;
    const ward: PcPoolDefinition = {
      id: wardPool, label: "Ward charges", capacity: 3, source: { name: "Warlock" },
      recovery: [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }],
    };
    const sheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      features: nerisVoss.build.features.map(grant => (grant.id === NERIS_IDS.magicalCunning
        ? { ...grant, poolIds: [NERIS_IDS.magicalCunningPool, wardPool] }
        : grant.name === "Fey Ancestry" ? { ...grant, poolIds: [wardPool] } : grant)),
      pools: [...nerisVoss.build.pools, ward],
    } });
    const { recorder } = renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } }, sheet);
    await user.click(screen.getByRole("button", { name: "Configure uses" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Which uses" }), "Ward charges");
    const form = screen.getByRole("form", { name: "Configure uses for Magical Cunning" });
    expect(form).toHaveTextContent("Recovers: 1 on short rest · All on long rest");
    expect(form).toHaveTextContent("Shared with Fey Ancestry");
    const uses = within(form).getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "4");
    await user.click(within(form).getByRole("button", { name: "Save uses" }));

    expect(recorder.saves).toHaveLength(1);
    const { build } = recorder.saves[0];
    expect(build.pools).toEqual([...nerisVoss.build.pools, { ...ward, capacity: 4 }]);
    expect(build.features).toEqual(sheet.build.features);
  });
});

describe("Configure uses after a refresh", () => {
  test("a capacity-only edit keeps a recovery rule another save changed while the form was open", async () => {
    const user = userEvent.setup();
    const wardPool = "pool-ward" as PcManualPoolId;
    const ward: PcPoolDefinition = { id: wardPool, label: "Ward charges", capacity: 3, source: { name: "Warlock" }, recovery: [{ on: "short", kind: "all" }] };
    const sheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      features: nerisVoss.build.features.map(grant => (grant.id === NERIS_IDS.magicalCunning ? { ...grant, poolIds: [NERIS_IDS.magicalCunningPool, wardPool] } : grant)),
      pools: [...nerisVoss.build.pools, ward],
    } });
    // Another save turns the shared pool into a partial long-rest recovery.
    const partial: PcPoolDefinition = { ...ward, recovery: [{ on: "long", kind: "fixed", amount: 1 }] };
    const elsewhere = reprojectSheet(sheet, {
      build: { ...sheet.build, pools: sheet.build.pools.map(pool => (pool.id === wardPool ? partial : pool)) },
      revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 },
    });
    let first = true;
    const catalog = createFakeCatalog();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}>
        <FeaturesTab layout="wide" focus={{ grantId: NERIS_IDS.magicalCunning }} />
      </PcCatalogAdapterContext.Provider>,
      {
        sheet,
        saveBuild: (change, current) => {
          if (!first) return saveLocally(current, change);
          first = false;
          return { kind: "conflict", sheet: elsewhere, reason: "The character has changed." };
        },
      },
    );
    await user.click(screen.getByRole("button", { name: "Configure uses" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Which uses" }), "Ward charges");
    const form = screen.getByRole("form", { name: "Configure uses for Magical Cunning" });
    const uses = within(form).getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "4");
    await user.click(within(form).getByRole("button", { name: "Save uses" }));
    expect(await within(form).findByText(/Changed elsewhere, so this was not applied/)).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Save uses" }));

    expect(recorder.saves).toHaveLength(2);
    expect(recorder.saves[1].expectedRevision).toBe(elsewhere.revisions.build);
    expect(recorder.saves[1].build.pools.find(pool => pool.id === wardPool)).toEqual({ ...partial, capacity: 4 });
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
