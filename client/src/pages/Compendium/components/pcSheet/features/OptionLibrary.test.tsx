import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_IDS, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
import { nerisVoss } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { OptionLibrary, type OptionLibraryProps } from "./OptionLibrary.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

type Options = {
  props?: Partial<OptionLibraryProps>;
  catalog?: FakeCatalogOptions;
  saveBuild?: Parameters<typeof renderSheet>[1]["saveBuild"];
};

function renderLibrary({ props = {}, catalog: catalogOptions, saveBuild }: Options = {}) {
  const catalog = createFakeCatalog(catalogOptions);
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <OptionLibrary mode="assign" layout="wide" {...props} />
    </PcCatalogAdapterContext.Provider>,
    { sheet: nerisVoss, saveBuild },
  );
  return { ...result, catalog };
}

const options = () => screen.getByRole("list", { name: "Options" });
const optionRow = (name: string | RegExp) => within(options()).getByRole("button", { name });
const search = (user: ReturnType<typeof userEvent.setup>, text: string) =>
  user.type(screen.getByRole("searchbox", { name: "Search options by name or text" }), text);

describe("Browsing options", () => {
  test("searching and previewing three options, one the character lacks, changes nothing", async () => {
    const user = userEvent.setup();
    const { recorder, catalog } = renderLibrary();
    await search(user, "magic initiate");
    await user.click(optionRow(/^Magic Initiate Feat/));
    expect(screen.getByRole("article", { name: "Magic Initiate" })).toHaveTextContent("You learn two cantrips");
    await user.click(screen.getByRole("button", { name: "Magic Initiate (Cleric)" }));
    expect(screen.getByRole("article", { name: "Magic Initiate (Cleric)" })).toBeInTheDocument();

    await user.clear(screen.getByRole("searchbox", { name: "Search options by name or text" }));
    await search(user, "agonizing");
    await user.click(optionRow(/Agonizing Blast/));
    const preview = screen.getByRole("article", { name: "Agonizing Blast" });
    // A prerequisite is guidance, never a block.
    expect(preview).toHaveTextContent("Prerequisite (guidance, not enforced): Level 2+ Warlock");
    expect(screen.getByRole("button", { name: "Add to character" })).toBeEnabled();

    expect(recorder.saves).toHaveLength(0);
    expect(recorder.runs).toHaveLength(0);
    expect(catalog.calls.creates.length + catalog.calls.updates.length + catalog.calls.visibility.length).toBe(0);
  });

  test("Unassigned only keeps paging so later unassigned matches stay reachable", async () => {
    const user = userEvent.setup();
    // 26 options the character already has, then one it lacks: the first page is all acquired.
    const acquired = Array.from({ length: 26 }, (_, index) => ({
      id: 200 + index, kind: "feat" as const, name: `Aa Known ${String(index).padStart(2, "0")}`, source: "XPHB", origin: "imported" as const,
      metadata: {}, choices: [], references: [], sections: [{ text: "Known." }],
    }));
    const sheet = { ...nerisVoss, build: { ...nerisVoss.build, features: [
      ...nerisVoss.build.features,
      ...acquired.map(entry => ({ id: `grant-${entry.id}`, name: entry.name, category: "feat" as const, choices: [], paragraphs: [], source: { name: entry.name, book: "XPHB", catalogId: entry.id } })),
    ] } } as typeof nerisVoss;
    const catalog = createFakeCatalog({ options: [...acquired, { id: 300, kind: "feat", name: "Zz Unknown", source: "XPHB", origin: "imported", metadata: {}, choices: [], references: [], sections: [{ text: "New." }] }] });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><OptionLibrary mode="assign" layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    expect(within(options()).getAllByText("Already acquired")).toHaveLength(25);
    await user.click(screen.getByRole("checkbox", { name: "Unassigned only" }));
    expect(screen.queryByRole("list", { name: "Options" })).not.toBeInTheDocument();
    expect(screen.getByText("25 already acquired on this page.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(optionRow(/Zz Unknown/)).toBeInTheDocument();
    expect(screen.getByText("1 already acquired on this page.")).toBeInTheDocument();
  });

  test("a picker selects one filtered result and saves nothing to the sheet", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const { recorder } = renderLibrary({ props: { filter: { kind: "subclass", parentId: CATALOG_IDS.wizard }, onPick } });
    expect(within(options()).getAllByRole("button").map(button => button.textContent)).toEqual([expect.stringContaining("Evoker")]);
    await user.click(optionRow(/Evoker/));
    expect(screen.queryByRole("button", { name: "Add to character" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Select Evoker" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toMatchObject({ id: CATALOG_IDS.evoker, kind: "subclass" });
    expect(recorder.saves).toHaveLength(0);
    expect(recorder.runs).toHaveLength(0);
  });
});

describe("Adding an option to the character", () => {
  async function openCinderWard(user: ReturnType<typeof userEvent.setup>) {
    await search(user, "cinder");
    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    return screen.getByRole("form", { name: "Add Cinder Ward" });
  }

  test("Cinder Ward with an effect and two uses per long rest is one build change", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLibrary();
    const form = await openCinderWard(user);
    await user.click(within(form).getByRole("radio", { name: "Ember shell" }));
    await user.click(within(form).getByRole("checkbox", { name: "Track uses" }));
    const uses = within(form).getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "2");
    expect(within(form).getByRole("combobox", { name: "Recovers on" })).toHaveValue("long");
    expect(within(form).getByRole("region", { name: "Summary" })).toHaveTextContent("2 uses · All on long rest");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(nerisVoss.revisions.build);
    const grant = build.features.find(entry => entry.source.catalogId === CATALOG_IDS.cinderWard);
    expect(grant).toMatchObject({
      name: "Cinder Ward", category: "feat",
      choices: [{ key: "effect", selections: [{ key: "ember", label: "Ember shell" }] }],
    });
    expect(build.pools.find(pool => grant?.poolIds?.includes(pool.id))).toMatchObject({ capacity: 2, recovery: [{ on: "long", kind: "all" }] });
    expect(build.features).toHaveLength(nerisVoss.build.features.length + 1);
  });

  test("an option hidden since the preview shows 'No longer available', keeps the form and sends nothing more", async () => {
    const user = userEvent.setup();
    const saveBuild = vi.fn((): PcCommandOutcome => ({
      kind: "invalid", issues: [{ path: "build.features.8.source.catalogId", message: "The option is unavailable." }],
    }));
    const { recorder } = renderLibrary({ saveBuild });
    const form = await openCinderWard(user);
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(await within(form).findByText(/No longer available/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Add to character" })).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.runs).toHaveLength(0);
  });

  test("Acolyte's weighted choice rejects two increases to one ability before submit", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLibrary();
    await search(user, "acolyte");
    await user.click(optionRow(/Acolyte/));
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    const form = screen.getByRole("form", { name: "Add Acolyte" });
    await user.click(within(form).getByRole("radio", { name: "+2 / +1" }));
    await user.selectOptions(within(form).getByRole("combobox", { name: "Increase 1 (+2)" }), "Wisdom");
    await user.selectOptions(within(form).getByRole("combobox", { name: "Increase 2 (+1)" }), "Wisdom");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    expect(within(form).getByText("Each increase must go to a different ability.")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);

    await user.selectOptions(within(form).getByRole("combobox", { name: "Increase 2 (+1)" }), "Intelligence");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.at(-1)?.choices).toEqual([{
      key: "abilities", distribution: [2, 1],
      selections: [{ key: "wis", label: "Wisdom", weight: 2 }, { key: "int", label: "Intelligence", weight: 1 }],
    }]);
  });

  test("a stale revision shows the conflict and does not resend", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLibrary({ saveBuild: (change, current) => saveLocally(current, { ...change, expectedRevision: change.expectedRevision - 1 }) });
    const form = await openCinderWard(user);
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    expect(await within(form).findByText(/Changed elsewhere, so this was not applied/)).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
  });
});

describe("GM authoring and visibility", () => {
  test("a player sees no New, Copy, Edit or Hide controls", async () => {
    const user = userEvent.setup();
    renderLibrary({ catalog: { gm: false } });
    await user.click(optionRow(/Cinder Ward/));
    for (const name of ["New option", "Copy Cinder Ward", "Edit Cinder Ward", "Hide Cinder Ward"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    // Hidden rows never reach a player.
    expect(within(options()).queryByRole("button", { name: /Sealed Rite/ })).not.toBeInTheDocument();
  });

  test("create shows placement, editing homebrew does not, and imported rows cannot be edited", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    const create = screen.getByRole("form", { name: "New option" });
    expect(within(create).getByRole("group", { name: "Placement" })).toBeInTheDocument();
    expect(within(create).getByRole("radio", { name: "This campaign" })).toBeChecked();

    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Edit Cinder Ward" }));
    const edit = screen.getByRole("form", { name: "Edit Cinder Ward" });
    expect(within(edit).queryByRole("group", { name: "Placement" })).not.toBeInTheDocument();
    await user.click(within(edit).getByRole("button", { name: "Save option" }));
    // The edit sends the GM authoring input (step 04), keeping its choices.
    expect(catalog.calls.updates).toHaveLength(1);
    expect(catalog.calls.updates[0]).toMatchObject({ id: CATALOG_IDS.cinderWard, input: { name: "Cinder Ward", choices: [{ key: "effect" }] } });

    await user.click(optionRow(/^Fighter/));
    expect(screen.getByRole("button", { name: "Copy Fighter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide Fighter" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Fighter" })).not.toBeInTheDocument();
  });

  test("Hide calls setVisibility once and the row follows the next search result, not a local flip", async () => {
    const user = userEvent.setup();
    // The write succeeds, but the host has not re-read the catalog yet.
    let hold = true;
    const { catalog } = renderLibrary({ catalog: { gm: true, answer: ({ kind }) => (kind === "visibility" && hold ? { kind: "ok" } : undefined) } });
    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Hide Cinder Ward" }));
    expect(catalog.calls.visibility).toEqual([{ id: CATALOG_IDS.cinderWard, hidden: true }]);
    expect(screen.getByRole("button", { name: "Hide Cinder Ward" })).toBeInTheDocument();
    expect(within(optionRow(/Cinder Ward/)).queryByText("Hidden")).not.toBeInTheDocument();

    hold = false;
    // The re-read arrives with the row hidden.
    catalog.update(rows => rows.map(row => (row.id === CATALOG_IDS.cinderWard ? { ...row, placement: { campaignId: 1, hidden: true } } : row)));
    expect(await screen.findByRole("button", { name: "Show Cinder Ward" })).toBeInTheDocument();
    expect(within(optionRow(/Cinder Ward/)).getByText("Hidden")).toBeInTheDocument();
    expect(catalog.calls.visibility).toHaveLength(1);
  });

  test("library mode works without a character sheet", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ gm: true, campaignId: null });
    renderWithProviders(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><OptionLibrary mode="library" /></PcCatalogAdapterContext.Provider>,
    );
    await user.click(optionRow(/Cinder Ward/));
    expect(screen.getByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to character" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Unassigned only" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New option" }));
    // Without a campaign, a new option is global.
    expect(screen.queryByRole("radio", { name: "This campaign" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Every campaign (global)" })).toBeChecked();
  });
});
