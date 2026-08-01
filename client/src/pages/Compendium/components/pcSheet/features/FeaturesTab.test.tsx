import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcBuild, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { arcaneStudies, CATALOG_IDS, catalogOptions, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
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
const rowNames = () => within(acquiredList()).getAllByRole("button").map(button => button.firstElementChild?.textContent);
const groupNames = () => within(acquiredList()).getAllByRole("heading", { level: 4 }).map(heading => heading.firstChild?.textContent);

/** Opens a grant's `⋮` menu in the detail header and chooses one of its actions. */
async function chooseAction(user: ReturnType<typeof userEvent.setup>, grantName: string, action: string) {
  await user.click(screen.getByRole("button", { name: `Actions for ${grantName}` }));
  await user.click(screen.getByRole("menuitem", { name: action }));
}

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

  test("a category chip keeps only that category, and the list is grouped by category", async () => {
    const user = userEvent.setup();
    renderFeatures();
    expect(groupNames()).toEqual(["Class & subclass", "Species", "Feats", "Custom"]);
    const chips = within(screen.getByRole("group", { name: "Feature categories" }));
    expect(chips.getAllByRole("button").map(chip => chip.textContent)).toEqual(["All", "Class & subclass", "Species", "Feats", "Custom"]);
    expect(chips.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await user.click(chips.getByRole("button", { name: "Species" }));
    expect(chips.getByRole("button", { name: "Species" })).toHaveAttribute("aria-pressed", "true");
    expect(rowNames()).toEqual(["Elven Lineage", "Fey Ancestry"]);
    expect(groupNames()).toEqual(["Species"]);
  });

  test("wide and medium layouts read the first visible feature without a choice, and follow the filter", async () => {
    const user = userEvent.setup();
    const { unmount } = renderFeatures({ layout: "wide" });
    const first = rowNames()[0]!;
    expect(within(acquiredList()).getByRole("button", { name: new RegExp(first) })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("article", { name: first })).toBeInTheDocument();
    expect(screen.queryByText("Choose a feature to read it.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Species" }));
    const species = screen.getByRole("article", { name: rowNames()[0]! });
    expect(species).toBeInTheDocument();
    expect(within(acquiredList()).getAllByRole("button")[0]).toHaveAttribute("aria-current", "true");
    unmount();

    renderFeatures({ layout: "medium" });
    expect(screen.getByRole("article", { name: rowNames()[0]! })).toBeInTheDocument();
  });

  test("compact starts on the list alone and does not open a detail by itself", () => {
    renderFeatures({ layout: "compact" });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(within(acquiredList()).getAllByRole("button").every(button => !button.hasAttribute("aria-current"))).toBe(true);
  });

  test("auto-selecting the first feature does not report a selection to the URL", () => {
    const onFocusChange = vi.fn();
    renderFeatures({ onFocusChange });
    expect(onFocusChange).not.toHaveBeenCalled();
  });

  test("a deep link beats the first-feature default and a filter that would hide it", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    function Harness() {
      const [focus, setFocus] = useState<FeaturesTabProps["focus"]>(undefined);
      return (
        <PcCatalogAdapterContext.Provider value={catalog.adapter}>
          <button type="button" onClick={() => setFocus({ grantId: NERIS_IDS.magicInitiate })}>Open Magic Initiate</button>
          <FeaturesTab layout="wide" focus={focus} onFocusChange={setFocus} />
        </PcCatalogAdapterContext.Provider>
      );
    }
    renderSheet(<Harness />, { sheet: nerisVoss });
    await user.click(screen.getByRole("button", { name: "Species" }));
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "ancestry");
    expect(rowNames()).toEqual(["Fey Ancestry"]);

    await user.click(screen.getByRole("button", { name: "Open Magic Initiate" }));
    expect(screen.getByRole("searchbox", { name: "Search features" })).toHaveValue("");
    expect(within(acquiredList()).getByRole("button", { name: /Magic Initiate \(Wizard\)/ })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("article", { name: "Magic Initiate (Wizard)" })).toBeInTheDocument();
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
    expect(screen.queryByRole("button", { name: "Rename" })).not.toBeInTheDocument();
    await chooseAction(user, "Magical Cunning", "Rename");
    const input = screen.getByRole("textbox", { name: "New name" });
    expect(input).toHaveFocus();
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

  test("the grant menu lists only the actions that apply, and Escape returns focus to it", async () => {
    const user = userEvent.setup();
    renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } });
    // A custom grant has no catalog link, so no choices to edit.
    const trigger = screen.getByRole("button", { name: "Actions for Magical Cunning" });
    await user.click(trigger);
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map(item => item.textContent)).toEqual(["Rename", "Action timing", "Configure uses", "Remove"]);
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  test("Action timing sets, updates and clears timing on an existing feature while keeping actionLabel", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } });
    await chooseAction(user, "Magical Cunning", "Action timing");
    const select = screen.getByRole("combobox", { name: "Action timing" });
    expect(select).toHaveFocus();
    expect(select).toHaveValue("other");
    await user.selectOptions(select, "action");
    await user.click(screen.getByRole("button", { name: "Save timing" }));

    expect(recorder.saves).toHaveLength(1);
    const updated = recorder.saves[0].build.features.find(grant => grant.id === NERIS_IDS.magicalCunning)!;
    expect(updated.timing).toBe("action");
    expect(updated.actionLabel).toBe("1-minute rite");

    // Clearing removes the timing key while still keeping actionLabel.
    await chooseAction(user, "Magical Cunning", "Action timing");
    await user.selectOptions(screen.getByRole("combobox", { name: "Action timing" }), "");
    await user.click(screen.getByRole("button", { name: "Save timing" }));

    expect(recorder.saves).toHaveLength(2);
    const cleared = recorder.saves[1].build.features.find(grant => grant.id === NERIS_IDS.magicalCunning)!;
    expect("timing" in cleared).toBe(false);
    expect(cleared.actionLabel).toBe("1-minute rite");
  });

  test("Action timing is available on a catalog grant without a timing and saves the chosen value", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { grantId: CATALOG_GRANT_IDS.acolyte } }, catalogNeris);
    await chooseAction(user, "Acolyte", "Action timing");
    const select = screen.getByRole("combobox", { name: "Action timing" });
    expect(select).toHaveValue("");
    await user.selectOptions(select, "bonus action");
    await user.click(screen.getByRole("button", { name: "Save timing" }));

    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.find(grant => grant.id === CATALOG_GRANT_IDS.acolyte)?.timing).toBe("bonus action");
  });

  test("Remove asks first and sends one build change that drops only that grant", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } });
    await chooseAction(user, "Magical Cunning", "Remove");
    expect(recorder.saves).toHaveLength(0);
    const confirm = screen.getByRole("group", { name: "Remove Magical Cunning" });
    await user.click(within(confirm).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("group", { name: "Remove Magical Cunning" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Magical Cunning" })).toHaveFocus();

    await chooseAction(user, "Magical Cunning", "Remove");
    await user.click(within(screen.getByRole("group", { name: "Remove Magical Cunning" })).getByRole("button", { name: "Remove Magical Cunning" }));
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.map(grant => grant.id)).toEqual(nerisVoss.build.features.map(grant => grant.id).filter(id => id !== NERIS_IDS.magicalCunning));
    // The read detail moves on to the next feature.
    expect(await screen.findByRole("article", { name: rowNames()[0]! })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions for Magical Cunning" })).not.toBeInTheDocument();
  });

  test("a form opened for one feature does not carry over to the next feature", async () => {
    const user = userEvent.setup();
    renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } });
    await chooseAction(user, "Magical Cunning", "Rename");
    expect(screen.getByRole("textbox", { name: "New name" })).toHaveValue("Magical Cunning");
    await user.click(within(acquiredList()).getByRole("button", { name: /Fey Ancestry/ }));
    expect(screen.queryByRole("textbox", { name: "New name" })).not.toBeInTheDocument();
  });

  test("after adding a feature at compact width, Back and opening another feature still return to the list", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    function Harness() {
      const [focus, setFocus] = useState<FeaturesTabProps["focus"]>(undefined);
      return (
        <PcCatalogAdapterContext.Provider value={catalog.adapter}>
          <FeaturesTab layout="compact" focus={focus} onFocusChange={setFocus} />
        </PcCatalogAdapterContext.Provider>
      );
    }
    renderSheet(<Harness />, { sheet: nerisVoss });
    await addFeature(user, "Add custom feature");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ember Tattoo");
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    expect(await screen.findByRole("article", { name: "Ember Tattoo" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to features" }));
    await user.click(within(acquiredList()).getByRole("button", { name: /Fey Ancestry/ }));
    expect(screen.getByRole("article", { name: "Fey Ancestry" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(acquiredList()).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  test("a read-only viewer gets no grant menu and no + Add feature", async () => {
    renderFeatures({ focus: { grantId: NERIS_IDS.magicalCunning } }, reprojectSheet(nerisVoss, { context: readOnlyContext() }));
    expect(screen.queryByRole("button", { name: "Actions for Magical Cunning" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add feature" })).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Magical Cunning" })).toBeInTheDocument();
  });

  test("Training & proficiencies is part of the acquired reader", () => {
    renderFeatures({ layout: "compact" });
    const training = screen.getByRole("region", { name: "Training & proficiencies" });
    expect(training).toHaveTextContent("Calligrapher's Supplies");
  });
});

describe("Edit choices without a form", () => {
  test("a catalog grant whose choices cannot be edited says so and can be closed", async () => {
    const user = userEvent.setup();
    // A catalog link the catalog no longer resolves.
    const gone = reprojectSheet(catalogNeris, {
      build: {
        ...catalogNeris.build,
        features: catalogNeris.build.features.map(grant => (grant.name === "Acolyte" ? { ...grant, source: { ...grant.source, catalogId: 99999 } } : grant)),
      },
    });
    renderFeatures({}, gone);
    await user.click(within(acquiredList()).getByRole("button", { name: /Acolyte/ }));
    await chooseAction(user, "Acolyte", "Edit choices");
    const close = await screen.findByRole("button", { name: "Close" });
    await user.click(close);
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Acolyte" })).toHaveFocus();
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
    await chooseAction(user, "Arcane Studies", "Edit choices");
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
    await chooseAction(user, "Magical Cunning", "Configure uses");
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
    await chooseAction(user, "Magical Cunning", "Configure uses");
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

/** Opens the `+ Add feature` menu and chooses one of its entries. */
async function addFeature(user: ReturnType<typeof userEvent.setup>, entry: "Browse catalog" | "Add custom feature") {
  await user.click(screen.getByRole("button", { name: "+ Add feature" }));
  await user.click(screen.getByRole("menuitem", { name: entry }));
  // The dialog moves focus into itself on the next frame; typing before that would race it.
  await waitFor(() => expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement));
}

describe("Adding a feature", () => {
  test("the menu offers the catalog and a custom feature, and Cancel leaves the sheet untouched", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    const trigger = screen.getByRole("button", { name: "+ Add feature" });
    await user.click(trigger);
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map(item => item.textContent)).toEqual(["Browse catalog", "Add custom feature"]);
    await user.click(screen.getByRole("menuitem", { name: "Add custom feature" }));
    expect(screen.getByRole("dialog", { name: "Add custom feature" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(recorder.saves).toHaveLength(0);
  });

  test("Browse catalog picks an option, shows its form, and adding is one build change that opens the new feature", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await addFeature(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "cinder");
    await user.click(await within(picker).findByRole("option", { name: /Cinder Ward/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Cinder Ward" }));

    const form = await screen.findByRole("form", { name: "Add Cinder Ward" });
    expect(screen.queryByRole("dialog", { name: "Add a feature" })).not.toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
    expect(within(form).getByRole("combobox", { name: "Action timing" })).toHaveValue("reaction");
    await user.click(within(form).getByRole("radio", { name: "Ember shell" }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(nerisVoss.revisions.build);
    expect(build.features.find(grant => grant.source.catalogId === CATALOG_IDS.cinderWard)).toMatchObject({
      name: "Cinder Ward", category: "feat", timing: "reaction",
      choices: [{ key: "effect", selections: [{ key: "ember", label: "Ember shell" }] }],
    });
    expect(build.features).toHaveLength(nerisVoss.build.features.length + 1);
    expect(await screen.findByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("Browse catalog lets the player clear a suggested timing to None so no timing key is saved", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await addFeature(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "cinder");
    await user.click(await within(picker).findByRole("option", { name: /Cinder Ward/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Cinder Ward" }));

    const form = await screen.findByRole("form", { name: "Add Cinder Ward" });
    const select = within(form).getByRole("combobox", { name: "Action timing" });
    expect(select).toHaveValue("reaction");
    await user.selectOptions(select, "");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const added = recorder.saves[0].build.features.find(grant => grant.source.catalogId === CATALOG_IDS.cinderWard)!;
    expect("timing" in added).toBe(false);
  });

  test("an option hidden since it was picked says so, keeps the form and sends nothing more", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss, saveBuild: () => ({ kind: "invalid", issues: [{ path: "build.features.8.source.catalogId", message: "The option is unavailable." }] }) },
    );
    await addFeature(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "cinder");
    await user.click(await within(picker).findByRole("option", { name: /Cinder Ward/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Cinder Ward" }));
    const form = await screen.findByRole("form", { name: "Add Cinder Ward" });
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(await within(form).findByText(/No longer available/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Add to character" })).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
  });

  test("a viewer who cannot edit the build is not offered the catalog picker", () => {
    renderFeatures({}, reprojectSheet(nerisVoss, { context: readOnlyContext() }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Browse catalog" })).not.toBeInTheDocument();
  });
});

describe("Custom feature", () => {
  test("saving sends one build change with the name, text and uses, and never calls the catalog", async () => {
    const user = userEvent.setup();
    const { recorder, catalog } = renderFeatures();
    await addFeature(user, "Add custom feature");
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
    // The new grant opens in the reader, and the dialog is gone.
    expect(await screen.findByRole("article", { name: "Ember Tattoo" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add feature" })).toHaveFocus();
  });

  test("an empty name is rejected before anything is sent", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await addFeature(user, "Add custom feature");
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    expect(screen.getByText("Enter a name.")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
  });
});
