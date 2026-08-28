import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PcCatalogAdapterContext, type PcCatalogLifecycle } from "../catalogAdapter.js";
import { DependantsError } from "../../provenance/DeleteRecordDialog.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
import { nerisVoss } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { OptionLibrary, type OptionLibraryProps } from "./OptionLibrary.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

type Options = {
  props?: Partial<OptionLibraryProps>;
  lifecycle?: PcCatalogLifecycle;
  catalog?: FakeCatalogOptions;
  saveBuild?: Parameters<typeof renderSheet>[1]["saveBuild"];
};

function renderLibrary({ props = {}, catalog: catalogOptions, saveBuild, lifecycle }: Options = {}) {
  const catalog = createFakeCatalog(catalogOptions);
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={lifecycle ? { ...catalog.adapter, lifecycle } : catalog.adapter}>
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
      ...acquired.map(entry => ({ id: `feature-${entry.id}`, name: entry.name, category: "feat" as const, choices: [], paragraphs: [], source: { name: entry.name, book: "XPHB", catalogId: entry.id } })),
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

  test("Browse narrows to a class or species parent", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.type(screen.getByRole("combobox", { name: "Find parent" }), "wiz");
    await user.click(screen.getByRole("option", { name: /^Wizard ·/ }));
    expect(within(options()).getAllByRole("button").map(button => within(button).getByText(/./, { selector: "span:first-child" }).textContent)).toEqual(["Evoker"]);
    await user.click(screen.getByRole("button", { name: "Clear parent" }));
    expect(optionRow(/Champion/)).toBeInTheDocument();
  });

  test("changing Kind to Background clears irrelevant filters and leaves Kind reachable", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ props: { mode: "library" } });
    await user.selectOptions(screen.getByRole("combobox", { name: "Level" }), "3");
    await user.type(screen.getByRole("textbox", { name: "Option family" }), "EI");
    await user.type(screen.getByRole("combobox", { name: "Find parent" }), "wiz");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(catalog.calls.searches.at(-1)).toMatchObject({ level: 3, family: "EI", parentId: CATALOG_IDS.wizard });

    const kind = screen.getByRole("combobox", { name: "Kind" });
    await user.selectOptions(kind, "background");
    expect(screen.queryByRole("combobox", { name: "Level" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Find parent" })).not.toBeInTheDocument();
    expect(optionRow(/^Acolyte/)).toHaveAccessibleName(/^Acolyte XPHB · 2024\s*Official$/);

    await user.selectOptions(kind, "");
    expect(screen.getByRole("combobox", { name: "Level" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Option family" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Find parent" })).toHaveValue("");
  });

  test("GM pick mode offers selection without catalog authoring", async () => {
    const user = userEvent.setup();
    renderLibrary({ props: { mode: "library", onPick: vi.fn() }, catalog: { gm: true } });
    await user.click(optionRow(/Cinder Ward/));
    expect(screen.getByRole("button", { name: "Select Cinder Ward" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^(New option|Copy Cinder Ward|Edit Cinder Ward|Hide Cinder Ward)/ })).not.toBeInTheDocument();
  });

  test("at compact width a result's detail takes focus, and Back returns it to that row", async () => {
    const user = userEvent.setup();
    renderLibrary({ props: { layout: "compact" } });
    await user.click(optionRow(/Cinder Ward/));
    expect(screen.getByRole("region", { name: "Option detail" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Back to options" }));
    expect(optionRow(/Cinder Ward/)).toHaveFocus();
  });

  test("at compact width Back returns focus to the row that opened the detail, after following a reference", async () => {
    const user = userEvent.setup();
    renderLibrary({ props: { layout: "compact" } });
    await user.click(optionRow(/^Magic Initiate Feat/));
    await user.click(screen.getByRole("button", { name: "Magic Initiate (Cleric)" }));
    expect(screen.getByRole("article", { name: "Magic Initiate (Cleric)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to options" }));
    expect(optionRow(/^Magic Initiate Feat/)).toHaveFocus();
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
    const feature = build.features.find(entry => entry.source.catalogId === CATALOG_IDS.cinderWard);
    expect(feature).toMatchObject({
      name: "Cinder Ward", category: "feat", timing: "reaction",
      choices: [{ key: "effect", selections: [{ key: "ember", label: "Ember shell" }] }],
    });
    expect(build.pools.find(pool => feature?.poolIds?.includes(pool.id))).toMatchObject({ capacity: 2, recovery: [{ on: "long", kind: "all" }] });
    expect(build.features).toHaveLength(nerisVoss.build.features.length + 1);
  });

  test("adding an option prefills the suggested timing and lets the player choose None", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLibrary();
    const form = await openCinderWard(user);
    const select = within(form).getByRole("combobox", { name: "Action timing" });
    expect(select).toHaveValue("reaction");
    expect(within(form).getByRole("region", { name: "Summary" })).toHaveTextContent("Action timing: Reaction");

    await user.selectOptions(select, "");
    expect(within(form).getByRole("region", { name: "Summary" })).not.toHaveTextContent("Action timing:");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const feature = recorder.saves[0].build.features.find(entry => entry.source.catalogId === CATALOG_IDS.cinderWard)!;
    expect("timing" in feature).toBe(false);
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

  test("family and spell choices reach every allowed family and match the server's damage type predicate", async () => {
    const user = userEvent.setup();
    const archery = {
      id: 71, kind: "optionalFeature" as const, name: "Archery Style", source: "XPHB", origin: "imported" as const, families: ["FS"],
      metadata: {}, choices: [], references: [], sections: [{ text: "+2 to ranged attack rolls." }],
    };
    const eclectic = {
      id: 72, kind: "feat" as const, name: "Eclectic Training", source: "XPHB", origin: "imported" as const,
      metadata: {}, references: [], sections: [{ text: "An invocation or a fighting style, and a fire spell." }],
      choices: [
        { kind: "optionalFeature" as const, key: "option", label: "Invocation or style", count: 1, filter: { families: ["EI", "FS"] } },
        { kind: "spell" as const, key: "spell", label: "Fire spell", count: 1, filter: { levels: [0, 1], damageTypes: ["fire"] } },
      ],
    };
    const { recorder } = renderLibrary({ catalog: { options: [...catalogOptions(), archery, eclectic] } });
    await search(user, "eclectic");
    await user.click(optionRow(/Eclectic Training/));
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    const form = screen.getByRole("form", { name: "Add Eclectic Training" });

    expect(within(form).getByRole("radio", { name: "Agonizing Blast" })).toBeInTheDocument();
    await user.selectOptions(within(form).getByRole("combobox", { name: "Option family" }), "FS");
    await user.click(within(form).getByRole("radio", { name: "Archery Style" }));

    const spells = within(form).getByRole("list", { name: "Fire spell" });
    expect(within(spells).getAllByRole("radio").map(radio => radio.closest("label")?.textContent)).toEqual(["Fire Bolt", "Chromatic Orb"]);
    await user.click(within(spells).getByRole("radio", { name: "Fire Bolt" }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const added = recorder.saves[0].build.features.find(feature => feature.source.catalogId === 72);
    expect(added?.choices).toEqual([
      { key: "option", selections: [{ key: "new-71", label: "Archery Style", catalogId: 71 }] },
      { key: "spell", selections: [{ key: "new-spell-102", label: "Fire Bolt", spellId: 102 }] },
    ]);
  });

  test("a family choice offers only rows the save accepts, though the search matches sources case-insensitively", async () => {
    const user = userEvent.setup();
    const lowercase = {
      id: 73, kind: "optionalFeature" as const, name: "Lowercase Blast", source: "xphb", origin: "imported" as const, families: ["EI"],
      metadata: {}, choices: [], references: [], sections: [{ text: "Same family, differently cased source." }],
    };
    const strict = {
      id: 74, kind: "feat" as const, name: "Strict Invoker", source: "XPHB", origin: "imported" as const,
      metadata: {}, references: [], sections: [{ text: "One XPHB invocation." }],
      choices: [{ kind: "optionalFeature" as const, key: "invocation", label: "XPHB invocation", count: 1, filter: { families: ["EI"], sources: ["XPHB"] } }],
    };
    renderLibrary({ catalog: { options: [...catalogOptions(), lowercase, strict] } });
    await search(user, "strict");
    await user.click(optionRow(/Strict Invoker/));
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    const form = screen.getByRole("form", { name: "Add Strict Invoker" });
    expect(within(form).getByRole("radio", { name: "Agonizing Blast" })).toBeInTheDocument();
    expect(within(form).queryByRole("radio", { name: "Lowercase Blast" })).not.toBeInTheDocument();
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

  test("create shows placement and editing a stored option does not", async () => {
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

  });

  test("editing an imported option saves it in place, with no copy prompt", async () => {
    const user = userEvent.setup();
    const fighterAuthoring = { kind: "class" as const, name: "Fighter", source: "XPHB", edition: "2024" as const, metadata: {}, sections: [{ text: "A master of martial combat." }], choices: [], references: [] };
    const { catalog } = renderLibrary({ catalog: { gm: true, options: catalogOptions().map(row => row.id === CATALOG_IDS.fighter ? { ...row, authoring: fighterAuthoring } : row) } });
    await user.click(optionRow(/^Fighter/));
    expect(screen.getByRole("button", { name: "Hide Fighter" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit Fighter" }));
    const edit = screen.getByRole("form", { name: "Edit Fighter" });
    expect(edit).not.toHaveTextContent(/homebrew copy/i);
    const text = within(edit).getByRole("textbox", { name: "Section 1" });
    await user.clear(text);
    await user.type(text, "Our table's fighter.");
    await user.click(within(edit).getByRole("button", { name: "Save option" }));
    expect(catalog.calls.creates).toEqual([]);
    expect(catalog.calls.updates).toMatchObject([{ id: CATALOG_IDS.fighter, input: { name: "Fighter", source: "XPHB", sections: [{ text: "Our table's fighter." }] } }]);
  });

  test("editing a stored choice keeps its key and the values that stay", async () => {
    const user = userEvent.setup();
    const authoring = {
      kind: "feat" as const, name: "Toolhand", source: "homebrew", metadata: {}, sections: [{ text: "Pick a tool." }], references: [],
      choices: [{ kind: "proficiency" as const, key: "tool", label: "Tool", count: 1, values: [{ value: "kit-1", label: "Kit (rope, hook)" }, { value: "kit-2", label: "Lute" }] }],
    };
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), {
      ...authoring, id: 94, origin: "homebrew", placement: { campaignId: 1, hidden: false }, authoring,
    }] } });
    await user.click(optionRow(/Toolhand/));
    await user.click(screen.getByRole("button", { name: "Edit Toolhand" }));
    const choice = within(screen.getByRole("group", { name: "Choices" })).getByRole("listitem", { name: "Tool" });
    await user.type(within(choice).getByRole("textbox", { name: "Values (one per line)" }), "{Backspace}e{Enter}Drum");
    await user.click(screen.getByRole("button", { name: "Save option" }));
    expect(catalog.calls.updates[0].input.choices).toEqual([{ ...authoring.choices[0], values: [...authoring.choices[0].values, { value: "drum", label: "Drum" }] }]);
  });

  test("canceling a changed option asks before dropping the edit", async () => {
    const user = userEvent.setup();
    renderLibrary({ catalog: { gm: true } });
    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Edit Cinder Ward" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Cinder Ward!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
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

  test("a copy leaves out the original's variant links, so its create body is valid", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true } });
    await search(user, "magic initiate");
    await user.click(optionRow(/^Magic Initiate Feat/));
    await user.click(screen.getByRole("button", { name: "Copy Magic Initiate" }));
    const copy = screen.getByRole("form", { name: "Copy Magic Initiate" });
    expect(copy).toHaveTextContent("Variants of Magic Initiate stay with the original");
    await user.click(within(copy).getByRole("button", { name: "Create option" }));

    expect(catalog.calls.creates).toHaveLength(1);
    const [created] = catalog.calls.creates;
    expect(created).toMatchObject({ kind: "feat", name: "Magic Initiate (copy)", source: "homebrew", placement: "campaign" });
    expect(created.references?.filter(reference => reference.relation === "variant")).toEqual([]);
    // The variant choice still offers the three lists.
    expect(created.choices?.[0]).toMatchObject({ kind: "variant", optionIds: [CATALOG_IDS.initiateCleric, CATALOG_IDS.initiateDruid, CATALOG_IDS.initiateWizard] });
  });

  test("a GM sets a parent and features by level from scoped option search", async () => {
    const user = userEvent.setup();
    const recovery = {
      id: 81, kind: "classFeature" as const, name: "Arcane Recovery", source: "XPHB", origin: "imported" as const,
      metadata: {}, choices: [], references: [], sections: [{ text: "Recover slots on a short rest." }],
    };
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), recovery] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    let form = screen.getByRole("form", { name: "New option" });
    await user.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Subclass");
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Inkwright");
    await user.type(within(form).getByRole("textbox", { name: "Section 1" }), "Ink becomes spellwork.");
    await user.type(within(form).getByRole("combobox", { name: "Find parent" }), "wiz");
    await user.click(within(form).getByRole("option", { name: /^Wizard ·/ }));
    expect(within(form).getByText("Wizard", { selector: "strong" })).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Create option" }));
    expect(catalog.calls.creates[0]).toMatchObject({ kind: "subclass", name: "Inkwright", parentId: CATALOG_IDS.wizard });

    await user.click(screen.getByRole("button", { name: "New option" }));
    form = screen.getByRole("form", { name: "New option" });
    await user.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Class");
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Scrivener");
    await user.type(within(form).getByRole("textbox", { name: "Section 1" }), "A caster of written spells.");
    const levels = within(form).getByRole("group", { name: "Features by level" });
    await user.type(within(levels).getByRole("combobox", { name: "Find feature" }), "arcane");
    await user.click(within(levels).getByRole("option", { name: /^Arcane Recovery ·/ }));
    const level = within(levels).getByRole("spinbutton", { name: "Feature level" });
    await user.clear(level);
    await user.type(level, "2");
    await user.click(within(levels).getByRole("button", { name: "Add feature" }));
    expect(levels).toHaveTextContent("Level 2: Arcane Recovery");
    await user.click(within(form).getByRole("button", { name: "Create option" }));
    expect(catalog.calls.creates[1]).toMatchObject({ kind: "class", references: [{ relation: "progression", optionId: 81, level: 2 }] });
  });

  test("a global option's parent and features search offers only options in every campaign", async () => {
    const user = userEvent.setup();
    const homebrewClass = (id: number, name: string, campaignId: number | null) => ({
      id, kind: "class" as const, name, source: "homebrew", origin: "homebrew" as const, placement: { campaignId, hidden: false },
      metadata: {}, choices: [], references: [], sections: [{ text: `${name} class.` }],
    });
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), homebrewClass(95, "Hearthguard", 1), homebrewClass(96, "Wanderer", null)] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    const form = screen.getByRole("form", { name: "New option" });
    await user.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Subclass");
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Roadwarden");
    await user.type(within(form).getByRole("textbox", { name: "Section 1" }), "Guards the roads.");
    const parents = async () => {
      await user.click(within(form).getByRole("combobox", { name: "Find parent" }));
      return within(form).getAllByRole("option").filter(row => row.closest('[role="listbox"]')).map(row => row.textContent.split(" · ")[0]);
    };
    expect(await parents()).toEqual(["Fighter", "Hearthguard", "Wanderer", "Wizard"]);

    await user.click(within(form).getByRole("radio", { name: "Every campaign (global)" }));
    expect(await parents()).toEqual(["Fighter", "Wanderer", "Wizard"]);

    // A campaign-only parent picked first is refused locally once the option goes global.
    await user.click(within(form).getByRole("radio", { name: "This campaign" }));
    await user.click(within(form).getByRole("combobox", { name: "Find parent" }));
    await user.click(within(form).getByRole("option", { name: /^Hearthguard ·/ }));
    await user.click(within(form).getByRole("radio", { name: "Every campaign (global)" }));
    await user.click(within(form).getByRole("button", { name: "Create option" }));
    expect(within(form).getByRole("alert")).toHaveTextContent("Hearthguard exists only in this campaign");
    expect(catalog.calls.creates).toHaveLength(0);
  });

  test("a global copy cannot keep the original's campaign-only parent; the GM picks a global one", async () => {
    const user = userEvent.setup();
    const hearthguard = {
      id: 95, kind: "class" as const, name: "Hearthguard", source: "homebrew", origin: "homebrew" as const, placement: { campaignId: 1, hidden: false },
      metadata: {}, choices: [], references: [], sections: [{ text: "Hearthguard class." }],
    };
    const authoring = {
      kind: "subclass" as const, name: "Roadwarden", source: "homebrew", metadata: {}, parentId: 95,
      sections: [{ text: "Guards the roads." }], choices: [], references: [],
    };
    const roadwarden = {
      id: 97, kind: "subclass" as const, name: "Roadwarden", source: "homebrew", origin: "homebrew" as const, placement: { campaignId: 1, hidden: false },
      parent: { id: 95, kind: "class" as const, name: "Hearthguard", source: "homebrew", origin: "homebrew" as const }, metadata: {}, choices: [], references: [], sections: [{ text: "Guards the roads." }], authoring,
    };
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), hearthguard, roadwarden] } });
    await user.click(optionRow(/Roadwarden/));
    await user.click(screen.getByRole("button", { name: "Copy Roadwarden" }));
    const form = screen.getByRole("form", { name: "Copy Roadwarden" });
    await user.click(within(form).getByRole("radio", { name: "Every campaign (global)" }));
    await user.click(within(form).getByRole("button", { name: "Create option" }));
    expect(within(form).getByRole("alert")).toHaveTextContent("Hearthguard exists only in this campaign");
    expect(catalog.calls.creates).toHaveLength(0);

    await user.click(within(form).getByRole("button", { name: "Clear parent" }));
    await user.click(within(form).getByRole("combobox", { name: "Find parent" }));
    await user.click(within(form).getByRole("option", { name: /^Wizard ·/ }));
    await user.click(within(form).getByRole("button", { name: "Create option" }));
    expect(catalog.calls.creates).toHaveLength(1);
    expect(catalog.calls.creates[0]).toMatchObject({ name: "Roadwarden (copy)", parentId: CATALOG_IDS.wizard, placement: "global" });
  });

  test("Show more never asks for more than 100 rows and pages on to later global matches", async () => {
    const user = userEvent.setup();
    const campaignClass = (index: number) => ({
      id: 1000 + index, kind: "class" as const, name: `Camp ${String(index).padStart(3, "0")}`, source: "homebrew", origin: "homebrew" as const,
      placement: { campaignId: 1, hidden: false }, metadata: {}, choices: [], references: [], sections: [{ text: "A campaign class." }],
    });
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), ...Array.from({ length: 101 }, (_, index) => campaignClass(index))] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    const form = screen.getByRole("form", { name: "New option" });
    await user.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Subclass");
    await user.click(within(form).getByRole("radio", { name: "Every campaign (global)" }));
    for (let click = 0; click < 15 && !within(form).queryByRole("option", { name: /^Fighter ·/ }); click += 1) {
      await user.click(within(form).getByRole("button", { name: "Show more parent matches" }));
    }
    expect(within(form).getByRole("option", { name: /^Fighter ·/ })).toBeInTheDocument();
    expect(catalog.calls.searches.filter(query => query.kind === "class").every(query => (query.limit ?? 25) <= 100)).toBe(true);
  });

  test("an untouched edit keeps a stored parent that this view cannot show", async () => {
    const user = userEvent.setup();
    const authoring = {
      kind: "subclass" as const, name: "Orphan Path", source: "homebrew", metadata: {}, parentId: 1234,
      sections: [{ text: "Its class is out of scope here." }], choices: [], references: [],
    };
    const orphan = {
      id: 93, kind: "subclass" as const, name: "Orphan Path", source: "homebrew", origin: "homebrew" as const, placement: { campaignId: 1, hidden: false },
      metadata: {}, choices: [], references: [], sections: [{ text: "Its class is out of scope here." }], authoring,
    };
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), orphan] } });
    await user.click(optionRow(/Orphan Path/));
    await user.click(screen.getByRole("button", { name: "Edit Orphan Path" }));
    const form = screen.getByRole("form", { name: "Edit Orphan Path" });
    expect(within(form).getByRole("group", { name: "Parent" })).toHaveTextContent("Parent: option 1234");
    await user.click(within(form).getByRole("button", { name: "Save option" }));
    expect(catalog.calls.updates).toEqual([{ id: 93, input: authoring }]);
  });

  test("an edit sends the authoring body back unchanged and refuses to start without one", async () => {
    const user = userEvent.setup();
    const guarded = {
      kind: "feat" as const, name: "Guarded Rite", source: "homebrew", edition: "2024" as const, metadata: {},
      sections: [{ text: "Open text." }, { text: "Only while Fighter is visible.", requiresOptionIds: [CATALOG_IDS.fighter] }],
      prerequisites: [{ text: "Fighter training", requiresOptionIds: [CATALOG_IDS.fighter] }],
      choices: [], references: [{ relation: "mention" as const, optionId: CATALOG_IDS.fighter }],
    };
    const rows = [
      ...catalogOptions(),
      { id: 91, kind: "feat" as const, name: "Guarded Rite", source: "homebrew", origin: "homebrew" as const, edition: "2024" as const, placement: { campaignId: 1, hidden: false }, metadata: {}, choices: [], references: [], sections: [{ text: "Open text." }], authoring: guarded },
      { id: 92, kind: "feat" as const, name: "Unauthored Rite", source: "homebrew", origin: "homebrew" as const, placement: { campaignId: 1, hidden: false }, metadata: {}, choices: [], references: [], sections: [{ text: "No authoring copy." }] },
    ];
    const { catalog } = renderLibrary({ catalog: { gm: true, options: rows } });
    await user.click(optionRow(/Guarded Rite/));
    await user.click(screen.getByRole("button", { name: "Edit Guarded Rite" }));
    await user.click(within(screen.getByRole("form", { name: "Edit Guarded Rite" })).getByRole("button", { name: "Save option" }));
    expect(catalog.calls.updates).toEqual([{ id: 91, input: guarded }]);

    await user.click(optionRow(/Unauthored Rite/));
    await user.click(screen.getByRole("button", { name: "Edit Unauthored Rite" }));
    expect(screen.getByRole("alert")).toHaveTextContent("authoring copy is not available");
    expect(screen.queryByRole("form", { name: "Edit Unauthored Rite" })).not.toBeInTheDocument();
    expect(catalog.calls.updates).toHaveLength(1);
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


describe("Provenance", () => {
  const stubLifecycle = (overrides: Partial<PcCatalogLifecycle> = {}): PcCatalogLifecycle => ({
    officialKey: id => ["official", id],
    official: vi.fn(async () => ({ kind: "class" as const, name: "Fighter", source: "XPHB", metadata: {}, sections: [{ text: "Official text." }], choices: [], references: [] })),
    reset: vi.fn(async id => { throw new Error(`unexpected reset ${id}`); }),
    duplicate: vi.fn(async id => { throw new Error(`unexpected duplicate ${id}`); }),
    remove: vi.fn(async () => undefined),
    campaigns: vi.fn(async () => null),
    setCampaigns: vi.fn(async () => ({ inCampaign: true })),
    ...overrides,
  });

  test("rows show Official and Homebrew, and the origin filter narrows the search", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true } });
    expect(within(optionRow(/^Fighter/)).getByText("Official")).toBeVisible();
    expect(within(optionRow(/Cinder Ward/)).getByText("Homebrew")).toBeVisible();

    await user.selectOptions(screen.getByRole("combobox", { name: "Origin" }), "homebrew");
    expect(catalog.calls.searches.some(query => query.origin === "homebrew")).toBe(true);
    expect(within(options()).queryByRole("button", { name: /^Fighter/ })).not.toBeInTheDocument();
    expect(optionRow(/Cinder Ward/)).toBeVisible();
  });

  test("a player sees the badge and filter but no lifecycle actions", async () => {
    const user = userEvent.setup();
    renderLibrary({ lifecycle: stubLifecycle() });
    expect(screen.getByRole("combobox", { name: "Origin" })).toBeVisible();
    await user.click(optionRow(/^Fighter/));
    expect(screen.getByTestId("provenance-note")).toHaveTextContent("Official");
    expect(screen.queryByRole("button", { name: "Actions for Fighter" })).not.toBeInTheDocument();
  });

  test("Reset to official is offered only for an edited option, and shows the changed fields", async () => {
    const user = userEvent.setup();
    const lifecycle = stubLifecycle({ reset: vi.fn(async () => { throw new Error("The server said no."); }) });
    const edited = { kind: "class" as const, name: "Fighter", source: "XPHB", metadata: {}, sections: [{ text: "Our table's text." }], choices: [], references: [] };
    renderLibrary({
      lifecycle,
      catalog: { gm: true, options: catalogOptions().map(row => row.id === CATALOG_IDS.fighter ? { ...row, origin: "edited" as const, authoring: edited } : row) },
    });
    await user.click(optionRow(/^Wizard/));
    await user.click(screen.getByRole("button", { name: "Actions for Wizard" }));
    expect(screen.queryByRole("menuitem", { name: "Reset to official…" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(optionRow(/^Fighter/));
    await user.click(screen.getByRole("button", { name: "Actions for Fighter" }));
    await user.click(screen.getByRole("menuitem", { name: "Reset to official…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Reset Fighter to official?" }));
    expect(await dialog.findByRole("table")).toHaveTextContent("Our table's text.");
    expect(dialog.getByRole("table")).toHaveTextContent("Official text.");
    await user.click(dialog.getByRole("button", { name: "Reset to official" }));
    // A failed reset keeps the dialog open with the error, after one attempt.
    expect(await dialog.findByRole("alert")).toHaveTextContent("The server said no.");
    expect(lifecycle.reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Reset Fighter to official?" })).toBeVisible();
  });

  test("Delete asks again with the dependants when the server reports them, then deletes with the cascade", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (_id: number, cascade: boolean) => {
      if (!cascade) throw new DependantsError(3);
    });
    renderLibrary({ lifecycle: stubLifecycle({ remove }), catalog: { gm: true } });
    await user.click(optionRow(/^Wizard/));
    await user.click(screen.getByRole("button", { name: "Actions for Wizard" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Delete Wizard?" }));
    await user.click(dialog.getByRole("button", { name: "Delete option" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("3 other options belong to Wizard and are deleted with it.");
    await user.click(dialog.getByRole("button", { name: "Delete all 4" }));
    expect(remove.mock.calls).toEqual([[CATALOG_IDS.wizard, false], [CATALOG_IDS.wizard, true]]);
    expect(screen.queryByRole("dialog", { name: "Delete Wizard?" })).not.toBeInTheDocument();
  });

  test("Duplicate opens the copy, and Available in… saves the chosen campaigns", async () => {
    const user = userEvent.setup();
    const copy = { ...catalogOptions().find(row => row.id === CATALOG_IDS.cinderWard)!, id: 9001, name: "Cinder Ward (copy)" };
    const duplicate = vi.fn(async () => copy);
    const setCampaigns = vi.fn(async () => ({ inCampaign: true }));
    renderLibrary({
      lifecycle: stubLifecycle({ duplicate, setCampaigns, campaigns: vi.fn(async () => [1]) }),
      catalog: { gm: true, options: [...catalogOptions(), copy] },
    });
    await user.click(optionRow(/^Cinder Ward(?! \(copy\))/));
    await user.click(screen.getByRole("button", { name: "Actions for Cinder Ward" }));
    await user.click(screen.getByRole("menuitem", { name: "Available in…" }));
    const campaigns = within(await screen.findByRole("dialog", { name: "Campaigns for Cinder Ward" }));
    await user.click(campaigns.getByRole("button", { name: "Save campaigns" }));
    expect(setCampaigns).toHaveBeenCalledWith(CATALOG_IDS.cinderWard, [1]);

    await user.click(screen.getByRole("button", { name: "Actions for Cinder Ward" }));
    await user.click(screen.getByRole("menuitem", { name: "Duplicate…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Duplicate Cinder Ward" }));
    await user.click(dialog.getByRole("button", { name: "Duplicate" }));
    expect(duplicate).toHaveBeenCalledWith(CATALOG_IDS.cinderWard, {});
    expect(await screen.findByRole("article", { name: "Cinder Ward (copy)" })).toBeVisible();
  });
});
