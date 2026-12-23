import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import type { PcCatalogOptionAuthoring, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { runeWarden } from "../../options/editor/model/optionDraft.fixtures.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PcCatalogAdapterContext, type PcCatalogAdapter, type PcCatalogLifecycle } from "../catalogAdapter.js";
import { dropOptionSlot } from "../../options/editor/optionDraftStore.js";
import { DependantsError } from "../../provenance/DeleteRecordDialog.js";
import { CATALOG_IDS, catalogOption, catalogOptions, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
import { nerisVoss } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { OptionLibrary, OptionPreview, type OptionLibraryProps } from "./OptionLibrary.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  dropOptionSlot();
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [] })));
});

/** The editor reads the signed-in GM and the campaigns. */
const gmProviders = () => ({ user: testUser(), campaigns: [testCampaign()] });

type Options = {
  props?: Partial<OptionLibraryProps>;
  lifecycle?: PcCatalogLifecycle;
  catalog?: FakeCatalogOptions;
  /** Replaces members of the fake adapter, to stage a read that is still loading or has failed. */
  adapter?: Partial<PcCatalogAdapter>;
  saveBuild?: Parameters<typeof renderSheet>[1]["saveBuild"];
};

function renderLibrary({ props = {}, catalog: catalogOptions, saveBuild, lifecycle, adapter }: Options = {}) {
  const catalog = createFakeCatalog(catalogOptions);
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={{ ...catalog.adapter, ...(lifecycle ? { lifecycle } : {}), ...adapter }}>
      <OptionLibrary mode="assign" layout="wide" {...props} />
    </PcCatalogAdapterContext.Provider>,
    { sheet: nerisVoss, saveBuild, providers: catalogOptions?.gm ? gmProviders() : undefined },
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
    await user.click(optionRow(/^Magic Initiate\s*Official\s*Feat/));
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
    expect(within(options()).getAllByRole("button")).toEqual([optionRow(/^Evoker/)]);
    await user.click(screen.getByRole("button", { name: "Clear parent: Wizard" }));
    expect(optionRow(/Champion/)).toBeInTheDocument();
  });

  test("changing Kind to Background clears irrelevant filters and leaves Kind reachable", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ props: { mode: "library" } });
    await user.selectOptions(screen.getByRole("combobox", { name: "Level" }), "3");
    await user.selectOptions(screen.getByRole("combobox", { name: "Option family" }), "EI");
    await user.type(screen.getByRole("combobox", { name: "Find parent" }), "wiz");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(catalog.calls.searches.at(-1)).toMatchObject({ level: 3, family: "EI", parentId: CATALOG_IDS.wizard });

    const kind = screen.getByRole("group", { name: "Kind" });
    await user.click(within(kind).getByRole("button", { name: "Backgrounds" }));
    expect(screen.queryByRole("combobox", { name: "Level" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Option family" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Find parent" })).not.toBeInTheDocument();
    expect(optionRow(/^Acolyte/)).toHaveAccessibleName(/^Acolyte\s*Official\s*XPHB · 2024$/);

    // A second press on the chosen kind clears it.
    await user.click(within(kind).getByRole("button", { name: "Backgrounds", pressed: true }));
    expect(screen.getByRole("combobox", { name: "Level" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Option family" })).toHaveValue("");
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
    await user.click(optionRow(/^Magic Initiate\s*Official\s*Feat/));
    await user.click(screen.getByRole("button", { name: "Magic Initiate (Cleric)" }));
    expect(screen.getByRole("article", { name: "Magic Initiate (Cleric)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to options" }));
    expect(optionRow(/^Magic Initiate\s*Official\s*Feat/)).toHaveFocus();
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

describe("Keyboard", () => {
  test("09-R2: arrow keys, Home and End move focus between the rows of the page without opening one", async () => {
    const user = userEvent.setup();
    renderLibrary();
    const rows = await within(await screen.findByRole("list", { name: "Options" })).findAllByRole("button");
    expect(rows.length).toBeGreaterThan(2);
    rows[0]!.focus();

    await user.keyboard("{ArrowDown}");
    expect(rows[1]).toHaveFocus();
    await user.keyboard("{End}");
    expect(rows.at(-1)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(rows.at(-1)).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(rows.at(-2)).toHaveFocus();
    await user.keyboard("{Home}");
    expect(rows[0]).toHaveFocus();
    expect(rows.some(row => row.getAttribute("aria-current") === "true")).toBe(false);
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
    await user.click(within(form).getByRole("button", { name: "Ember shell" }));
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

  test("Acolyte's weighted choice rejects a half-placed distribution before submit", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLibrary();
    await search(user, "acolyte");
    await user.click(optionRow(/Acolyte/));
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    const form = screen.getByRole("form", { name: "Add Acolyte" });
    // One ability takes one weight: a second press on it gives +2 back, so the answer stays half given.
    await user.click(within(form).getByRole("button", { name: /^Wisdom/ }));
    expect(within(form).getByRole("button", { name: "Wisdom, +2" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    expect(within(form).getByText("Choose an ability for each increase (+2, +1).")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);

    await user.click(within(form).getByRole("button", { name: /^Intelligence/ }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.at(-1)?.choices).toEqual([{
      key: "abilities", distribution: [2, 1],
      selections: [{ key: "wis", label: "Wisdom", weight: 2 }, { key: "int", label: "Intelligence", weight: 1 }],
    }]);
  });

  test("a feat's preview lists its fixed ability increase", async () => {
    const user = userEvent.setup();
    const durable = {
      id: 73, kind: "feat" as const, name: "Durable", source: "XPHB", origin: "imported" as const,
      metadata: { abilityIncreases: [{ ability: "con", amount: 1 }] }, choices: [], references: [], sections: [{ text: "Speedy Recovery." }],
    };
    renderLibrary({ catalog: { options: [...catalogOptions(), durable] } });
    await search(user, "durable");
    await user.click(optionRow(/Durable/));
    expect(await screen.findByText("Constitution +1")).toBeVisible();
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

    expect(within(form).getByRole("checkbox", { name: "Agonizing Blast" })).toBeInTheDocument();
    // Both families are listed, grouped, with no choosing between them first.
    expect(within(form).getByRole("heading", { name: "Eldritch invocation" })).toBeInTheDocument();
    await user.click(within(form).getByRole("checkbox", { name: "Archery Style" }));

    const spells = within(form).getByRole("group", { name: "Fire spell" });
    expect(within(spells).getAllByRole("checkbox").map(box => box.getAttribute("aria-label"))).toEqual(["Fire Bolt", "Chromatic Orb"]);
    await user.click(within(spells).getByRole("checkbox", { name: "Fire Bolt" }));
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
    expect(within(form).getByRole("checkbox", { name: "Agonizing Blast" })).toBeInTheDocument();
    expect(within(form).queryByRole("checkbox", { name: "Lowercase Blast" })).not.toBeInTheDocument();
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

  const name = () => screen.getByRole("textbox", { name: "Name" });
  const save = () => screen.getByRole("button", { name: "Save" });
  const stored = (id: number, fields: Partial<PcCatalogOptionAuthoring> & Pick<PcCatalogOptionAuthoring, "kind" | "name">, campaignId: number | null = 1): PcCatalogOptionDetail => {
    const authoring = { source: "homebrew", metadata: {}, sections: [{ text: `${fields.name} text.` }], choices: [], references: [], ...fields };
    return { id, kind: fields.kind, name: fields.name, source: "homebrew", origin: "homebrew", placement: { campaignId, hidden: false }, metadata: {}, choices: [], references: [], sections: authoring.sections, authoring };
  };

  test("a new option starts hidden in this campaign; a stored one has no placement fields", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    expect(screen.getByRole("group", { name: "New option" })).toBeInTheDocument();
    await user.type(name(), "Lantern Bearer");
    await user.type(screen.getByRole("textbox", { name: "Section 1 text" }), "You carry the light.");
    await user.click(save());
    expect(catalog.calls.creates).toEqual([{
      kind: "feat", name: "Lantern Bearer", source: "homebrew", sections: [{ text: "You carry the light." }], choices: [], references: [], metadata: {},
      placement: { campaignIds: [1], hidden: true },
    }]);
    expect(await screen.findByRole("article", { name: "Lantern Bearer" })).toBeInTheDocument();

    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Edit Cinder Ward" }));
    expect(screen.queryByRole("group", { name: "New option" })).not.toBeInTheDocument();
  });

  test("editing an imported option saves it in place and changes only the edited field", async () => {
    const user = userEvent.setup();
    const authoring = runeWarden();
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), { ...stored(90, authoring), origin: "imported" }] } });
    await user.click(optionRow(/Rune Warden/));
    await user.click(screen.getByRole("button", { name: "Edit Rune Warden" }));
    expect(save()).toBeDisabled();
    await user.type(name(), "!");
    await user.click(save());
    expect(catalog.calls.creates).toEqual([]);
    expect(catalog.calls.updates).toEqual([{ id: 90, input: { ...authoring, name: "Rune Warden!" } }]);
  });

  test("canceling a changed option asks before dropping the edit", async () => {
    const user = userEvent.setup();
    renderLibrary({ catalog: { gm: true } });
    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Edit Cinder Ward" }));
    await user.type(name(), "!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(name()).toHaveValue("Cinder Ward!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
  });

  test("leaving a changed option keeps its draft for Resume, also after the section unmounts", async () => {
    const user = userEvent.setup();
    const { unmount } = renderLibrary({ catalog: { gm: true } });
    await user.click(optionRow(/Cinder Ward/));
    await user.click(screen.getByRole("button", { name: "Edit Cinder Ward" }));
    await user.type(name(), "!");
    await user.click(optionRow(/^Fighter/));
    expect(screen.getByRole("article", { name: "Fighter" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Cinder Ward!");
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // The Options section unmounts on every tab switch.
    unmount();
    renderLibrary({ catalog: { gm: true } });
    await user.click(await screen.findByRole("button", { name: "Resume" }));
    expect(name()).toHaveValue("Cinder Ward!");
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

  describe("Showing a class with hidden features", () => {
    const base = { source: "homebrew", origin: "homebrew" as const, metadata: {}, choices: [], references: [], sections: [{ text: "Text." }] };
    const withFeatures = (featureHidden: boolean[], answer?: FakeCatalogOptions["answer"], adapter?: (base: PcCatalogAdapter) => Partial<PcCatalogAdapter>) => {
      const sealed: PcCatalogOptionDetail = { ...base, id: 500, kind: "class", name: "Runeguard", placement: { campaignId: 1, hidden: true } };
      const features: PcCatalogOptionDetail[] = featureHidden.map((hidden, index) => ({
        ...base, id: 501 + index, kind: "classFeature", name: `Rune ${index + 1}`, parent: { id: 500, kind: "class", name: "Runeguard", source: "homebrew", origin: "homebrew" },
        placement: { campaignId: 1, hidden },
      }));
      const fake = createFakeCatalog({ gm: true, options: [...catalogOptions(), sealed, ...features], answer });
      return renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), sealed, ...features], answer }, adapter: adapter?.(fake.adapter) });
    };
    // The features read of Runeguard (a class with a parent filter) answers like this; every other read is the fake's.
    const featuresRead = (status: "loading" | "error"): Parameters<typeof withFeatures>[2] => base => ({
      useSearch: (query, settings) => (query.parentId === 500
        ? { data: undefined, status, ...(status === "error" ? { error: "Offline" } : {}), retry: () => {} }
        : base.useSearch(query, settings)),
    });
    const open = async (user: ReturnType<typeof userEvent.setup>) => user.click(await within(options()).findByRole("button", { name: /^Runeguard/ }));

    test("asks once, and Show with its features shows the option and then each hidden feature", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([true, false, true]);
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      const dialog = screen.getByRole("dialog", { name: "Show Runeguard" });
      expect(dialog).toHaveTextContent("Also show its 2 hidden features?");
      expect(catalog.calls.visibility).toEqual([]);
      await user.click(within(dialog).getByRole("button", { name: "Show with its features" }));
      await screen.findByRole("button", { name: "Hide Runeguard" });
      expect(catalog.calls.visibility).toEqual([{ id: 500, hidden: false }, { id: 501, hidden: false }, { id: 503, hidden: false }]);
    });

    test("with one hidden feature the question and the button are singular", async () => {
      const user = userEvent.setup();
      withFeatures([true, false]);
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      const dialog = screen.getByRole("dialog", { name: "Show Runeguard" });
      expect(dialog).toHaveTextContent("Also show its 1 hidden feature?");
      expect(within(dialog).getByRole("button", { name: "Show with its feature" })).toBeInTheDocument();
    });

    test("while the hidden features are still being read, Show waits", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([true], undefined, featuresRead("loading"));
      await open(user);
      const show = screen.getByRole("button", { name: "Show Runeguard" });
      expect(show).toBeDisabled();
      await user.click(show);
      expect(catalog.calls.visibility).toEqual([]);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    test("when the hidden features could not be read, Show still shows the option and says so", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([true], undefined, featuresRead("error"));
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Runeguard is shown, but its hidden features could not be checked.");
      expect(catalog.calls.visibility).toEqual([{ id: 500, hidden: false }]);
    });

    test("Show only the option leaves its features hidden, and Cancel changes nothing", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([true]);
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(catalog.calls.visibility).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      await user.click(screen.getByRole("button", { name: "Show only Runeguard" }));
      await screen.findByRole("button", { name: "Hide Runeguard" });
      expect(catalog.calls.visibility).toEqual([{ id: 500, hidden: false }]);
    });

    test("without hidden features Show does not ask", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([false]);
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(catalog.calls.visibility).toEqual([{ id: 500, hidden: false }]);
    });

    test("names the features a failed call left hidden; the option stays shown", async () => {
      const user = userEvent.setup();
      const { catalog } = withFeatures([true, true], ({ kind, id }) => (kind === "visibility" && id === 502 ? { kind: "failed", message: "Nope" } : undefined));
      await open(user);
      await user.click(screen.getByRole("button", { name: "Show Runeguard" }));
      await user.click(screen.getByRole("button", { name: "Show with its features" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Runeguard is shown, but these features were not: Rune 2.");
      expect(catalog.calls.visibility.map(call => call.id)).toEqual([500, 501, 502]);
      expect(screen.getByRole("button", { name: "Hide Runeguard" })).toBeInTheDocument();
    });
  });

  /** The editor's own Kind select; the list's filter has the same name. */
  const setKind = async (user: ReturnType<typeof userEvent.setup>, kind: string) =>
    user.selectOptions(within(screen.getByRole("group", { name: "Identity" })).getByRole("combobox", { name: "Kind" }), kind);

  test("a GM sets a parent and features by level from scoped option search", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), stored(81, { kind: "classFeature", name: "Arcane Recovery" }, null)] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    await setKind(user, "Subclass");
    await user.type(name(), "Inkwright");
    await user.type(screen.getByRole("textbox", { name: "Section 1 text" }), "Ink becomes spellwork.");
    const parent = within(screen.getByRole("group", { name: "Belongs to" }));
    await user.type(parent.getByRole("combobox", { name: "Find parent" }), "wiz");
    await user.click(parent.getByRole("option", { name: /^Wizard ·/ }));
    await user.click(save());
    expect(catalog.calls.creates[0]).toMatchObject({ kind: "subclass", name: "Inkwright", parentId: CATALOG_IDS.wizard });

    await user.click(screen.getByRole("button", { name: "New option" }));
    await setKind(user, "Class");
    await user.type(name(), "Scrivener");
    await user.type(screen.getByRole("textbox", { name: "Section 1 text" }), "A caster of written spells.");
    const levels = within(screen.getByRole("group", { name: "Features by level" }));
    await user.type(levels.getByRole("combobox", { name: "Find feature" }), "arcane");
    await user.click(levels.getByRole("option", { name: /^Arcane Recovery ·/ }));
    const level = levels.getByRole("textbox", { name: "Arcane Recovery level" });
    await user.clear(level);
    await user.type(level, "2");
    await user.click(save());
    expect(catalog.calls.creates[1]).toMatchObject({ kind: "class", references: [{ relation: "progression", optionId: 81, level: 2 }] });
  });

  test("the feature picker tells same-named features apart by their class and level", async () => {
    const user = userEvent.setup();
    const asi = (id: number, parent: PcCatalogOptionDetail, level: number): PcCatalogOptionDetail =>
      ({ ...stored(id, { kind: "classFeature", name: "Ability Score Improvement" }, null), source: "XPHB", edition: "2024", level, parent: { id: parent.id, kind: parent.kind, name: parent.name, source: parent.source, origin: parent.origin } });
    const [fighter, wizard] = catalogOptions();
    renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), asi(81, fighter, 4), asi(82, wizard, 8)] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    await setKind(user, "Class");
    const levels = within(screen.getByRole("group", { name: "Features by level" }));
    await user.type(levels.getByRole("combobox", { name: "Find feature" }), "ability");
    expect(levels.getByRole("option", { name: "Ability Score Improvement · Fighter · Level 4 · XPHB · 2024" })).toBeInTheDocument();
    expect(levels.getByRole("option", { name: "Ability Score Improvement · Wizard · Level 8 · XPHB · 2024" })).toBeInTheDocument();
  });

  test("a global option links only to options in every campaign", async () => {
    const user = userEvent.setup();
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), stored(95, { kind: "class", name: "Hearthguard" }), stored(96, { kind: "class", name: "Wanderer" }, null)] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    await setKind(user, "Subclass");
    await user.type(name(), "Roadwarden");
    await user.type(screen.getByRole("textbox", { name: "Section 1 text" }), "Guards the roads.");
    const parent = within(screen.getByRole("group", { name: "Belongs to" }));
    const parents = async () => {
      await user.click(parent.getByRole("combobox", { name: "Find parent" }));
      return parent.getAllByRole("option").filter(row => row.closest('[role="listbox"]')).map(row => row.textContent.split(" · ")[0]);
    };
    expect(await parents()).toEqual(["Fighter", "Hearthguard", "Wanderer", "Wizard"]);
    const everywhere = () => within(screen.getByRole("group", { name: "New option" })).getByRole("radio", { name: /every campaign/i });
    await user.click(everywhere());
    expect(await parents()).toEqual(["Fighter", "Wanderer", "Wizard"]);

    // A campaign-only parent picked first is refused here once the option goes everywhere.
    await user.click(screen.getByRole("radio", { name: /only/i }));
    await user.click(parent.getByRole("combobox", { name: "Find parent" }));
    await user.click(parent.getByRole("option", { name: /^Hearthguard ·/ }));
    await user.click(everywhere());
    await user.click(save());
    expect(screen.getByRole("list", { name: "Issues" })).toHaveTextContent("Hearthguard is not in every campaign");
    expect(catalog.calls.creates).toHaveLength(0);
  });

  test("Show more never asks for more than 100 rows and pages on to later global matches", async () => {
    const user = userEvent.setup();
    const campaignClasses = Array.from({ length: 101 }, (_, index) => stored(1000 + index, { kind: "class", name: `Camp ${String(index).padStart(3, "0")}` }));
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), ...campaignClasses] } });
    await user.click(screen.getByRole("button", { name: "New option" }));
    await setKind(user, "Subclass");
    await user.click(screen.getByRole("radio", { name: /every campaign/i }));
    const parent = within(screen.getByRole("group", { name: "Belongs to" }));
    for (let click = 0; click < 15 && !parent.queryByRole("option", { name: /^Fighter ·/ }); click += 1) {
      await user.click(parent.getByRole("button", { name: "Show more parent matches" }));
    }
    expect(parent.getByRole("option", { name: /^Fighter ·/ })).toBeInTheDocument();
    expect(catalog.calls.searches.filter(query => query.kind === "class").every(query => (query.limit ?? 25) <= 100)).toBe(true);
  });

  test("an edit keeps a stored parent that this view cannot show", async () => {
    const user = userEvent.setup();
    const orphan = stored(93, { kind: "subclass", name: "Orphan Path", parentId: 1234 });
    const { catalog } = renderLibrary({ catalog: { gm: true, options: [...catalogOptions(), orphan] } });
    await user.click(optionRow(/Orphan Path/));
    await user.click(screen.getByRole("button", { name: "Edit Orphan Path" }));
    expect(screen.getByRole("group", { name: "Belongs to" })).toHaveTextContent("Option 1234 (stored link, not shown in this view)");
    await user.type(name(), "!");
    await user.click(save());
    expect(catalog.calls.updates).toEqual([{ id: 93, input: { ...orphan.authoring, name: "Orphan Path!" } }]);
  });

  test("an edit refuses to start without the authoring copy", async () => {
    const user = userEvent.setup();
    renderLibrary({ catalog: { gm: true } });
    await user.click(optionRow(/^Fighter/));
    await user.click(screen.getByRole("button", { name: "Edit Fighter" }));
    expect(screen.getByRole("alert")).toHaveTextContent("authoring copy is not available");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  test("library mode works without a character sheet", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ gm: true, campaignId: null });
    renderWithProviders(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><OptionLibrary mode="library" /></PcCatalogAdapterContext.Provider>,
      { user: testUser() },
    );
    await user.click(optionRow(/Cinder Ward/));
    expect(screen.getByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to character" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Unassigned only" })).not.toBeInTheDocument();
    // Without a campaign, a new option is in every campaign: there is nothing to choose.
    await user.click(screen.getByRole("button", { name: "New option" }));
    expect(within(screen.getByRole("group", { name: "New option" })).queryByRole("radio", { name: /only/i })).not.toBeInTheDocument();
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

    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Origin" }), "homebrew");
    expect(catalog.calls.searches.some(query => query.origin === "homebrew")).toBe(true);
    expect(within(options()).queryByRole("button", { name: /^Fighter/ })).not.toBeInTheDocument();
    expect(optionRow(/Cinder Ward/)).toBeVisible();
  });

  test("a player sees the badge and filter but no lifecycle actions", async () => {
    const user = userEvent.setup();
    renderLibrary({ lifecycle: stubLifecycle() });
    await user.click(screen.getByRole("button", { name: "More filters" }));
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

  const openDelete = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(optionRow(new RegExp(`^${name}`)));
    await user.click(screen.getByRole("button", { name: `Actions for ${name}` }));
    await user.click(screen.getByRole("menuitem", { name: "Delete…" }));
    return within(screen.getByRole("dialog", { name: `Delete ${name}?` }));
  };

  test("Delete names the options that belong to it on the first screen, and one click deletes them all", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async () => undefined);
    renderLibrary({ lifecycle: stubLifecycle({ remove }), catalog: { gm: true } });
    const dialog = await openDelete(user, "Wizard");
    // Evoker is its only child; a subclass may have features of its own, so the count is a floor.
    expect(dialog.getByRole("alert")).toHaveTextContent("At least 1 other option belongs to Wizard and is deleted with it.");
    await user.click(dialog.getByRole("button", { name: "Delete all" }));
    expect(remove.mock.calls).toEqual([[CATALOG_IDS.wizard, true, 1]]);
    expect(screen.queryByRole("dialog", { name: "Delete Wizard?" })).not.toBeInTheDocument();
  });

  test("Delete whose shown count is out of date falls into the server's count, and only that count is deleted", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (_id: number, _cascade: boolean, expected?: number) => {
      if (expected !== 4) throw new DependantsError(4);
    });
    renderLibrary({ lifecycle: stubLifecycle({ remove }), catalog: { gm: true } });
    const dialog = await openDelete(user, "Wizard");
    await user.click(dialog.getByRole("button", { name: "Delete all" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("4 other options belong to Wizard and are deleted with it.");
    expect(screen.getByRole("dialog", { name: "Delete Wizard?" })).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Delete all 5" }));
    expect(remove.mock.calls).toEqual([[CATALOG_IDS.wizard, true, 1], [CATALOG_IDS.wizard, true, 4]]);
    expect(screen.queryByRole("dialog", { name: "Delete Wizard?" })).not.toBeInTheDocument();
  });

  test("Delete of an option without children has no note, and the server's refusal still asks for the cascade", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (_id: number, cascade: boolean) => {
      if (!cascade) throw new DependantsError(3);
    });
    renderLibrary({ lifecycle: stubLifecycle({ remove }), catalog: { gm: true } });
    const dialog = await openDelete(user, "Acolyte");
    expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Delete option" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("3 other options belong to Acolyte and are deleted with it.");
    await user.click(dialog.getByRole("button", { name: "Delete all 4" }));
    expect(remove.mock.calls).toEqual([[CATALOG_IDS.acolyte, false, undefined], [CATALOG_IDS.acolyte, true, 3]]);
    expect(screen.queryByRole("dialog", { name: "Delete Acolyte?" })).not.toBeInTheDocument();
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

test("a feature a class lists at several levels is listed at each, each its own entry (P5-console, progression-137)", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const asi = { id: 137, kind: "classFeature" as const, name: "Ability Score Improvement", source: "XPHB", origin: "imported" as const };
  const bard: PcCatalogOptionDetail = {
    id: 136, kind: "class", name: "Bard", source: "XPHB", origin: "imported", sections: [], choices: [], metadata: {},
    references: [4, 8, 12, 16].map(level => ({ relation: "progression" as const, option: asi, level })),
  };
  renderWithProviders(<OptionPreview detail={bard} />);
  const references = within(screen.getByRole("region", { name: "References" }));
  expect(references.getAllByRole("listitem").map(item => item.textContent)).toEqual([4, 8, 12, 16].map(level => `Ability Score ImprovementLevel ${level}`));
  expect(errors.mock.calls.flat().join(" ")).not.toMatch(/same key/);
  errors.mockRestore();
});

test.each([
  ["imported", "Custom Lineage", "Choose a feat"],
  ["edited", "Custom Lineage", "Choose a feat"],
  ["homebrew", "Custom Lineage (copy)", "Pick your feat"],
] as const)("%s Custom Lineage keeps the feat label alone and lists restricted feat families", (origin, name, label) => {
  const detail: PcCatalogOptionDetail = {
    id: 90, name, kind: "species", origin, source: "TCE",
    metadata: {}, sections: [], references: [],
    choices: [
      { kind: "feat", key: "custom-lineage-feat", label, count: 1, filter: { families: [] } },
      { kind: "feat", key: "origin-feat", label: "Choose a feat", count: 1, filter: { families: ["O"] } },
    ],
  };
  renderWithProviders(<OptionPreview detail={detail} />);
  const rows = within(screen.getByRole("region", { name: "Choices" })).getAllByRole("listitem");
  expect(rows.map(row => row.textContent)).toEqual([label, "Choose a feat: Choose 1 from Origin feat"]);
});

describe("exclusive packages in the option preview", () => {
  const patron = (hidden: string[] = []): PcCatalogOptionDetail => ({
    id: 90, name: "Patron", kind: "background", origin: "homebrew", source: "IRONVALE", sections: [], references: [],
    metadata: { groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "iron", label: "First" }, { id: "keen", label: "Second" }] }] },
    choices: [
      ...[["iron", "Iron Will"], ["keen", "Keen Eye"]].map(([key, name], index) => ({
        kind: "catalog" as const, key, label: "Feat", count: 1, branch: { groupId: "feats", alternativeId: key },
        options: [{ id: 91 + index, name, kind: "feat" as const, origin: "homebrew" as const, source: "IRONVALE", ...(hidden.includes(name) ? { hidden: true as const } : {}) }],
      })),
      ...["First skill", "Second skill"].map((label, index) => ({
        kind: "skill" as const, key: `skill-${index}`, label, count: 1, values: [{ value: "history", label: "History" }, { value: "arcana", label: "Arcana" }],
      })),
    ],
  });

  test("one package question lists both feats while identical independent pools keep their own rows", () => {
    renderWithProviders(<OptionPreview detail={patron()} />);
    const rows = within(screen.getByRole("region", { name: "Choices" })).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/Choose a feat.*Iron Will.*Keen Eye/);
    expect(rows[1]).toHaveTextContent(/First skill.*History.*Arcana/);
    expect(rows[2]).toHaveTextContent(/Second skill.*History.*Arcana/);
  });

  test("hidden alternatives disappear and a package with no visible printing stays unavailable", () => {
    const { rerender } = renderWithProviders(<OptionPreview detail={patron(["Iron Will"])} />);
    const choices = () => screen.getByRole("region", { name: "Choices" });
    expect(choices()).toHaveTextContent(/Choose a feat.*Keen Eye/);
    expect(choices()).not.toHaveTextContent("Iron Will");
    rerender(<OptionPreview detail={patron(["Iron Will", "Keen Eye"])} />);
    expect(choices()).toHaveTextContent(/Choose a feat.*none of its options is available/);
    expect(within(choices()).getAllByRole("listitem")[0]).not.toHaveTextContent(/Iron Will|Keen Eye|Choose 1/);
  });

  test("a background whose granted feat is not available lists the same sentence", () => {
    const detail = catalogOption({ id: 94, kind: "background", name: "Wildspacer", source: "AAG", origin: "imported", unavailableFeat: true });
    renderWithProviders(<OptionPreview detail={detail} />);
    expect(within(screen.getByRole("region", { name: "Choices" })).getAllByRole("listitem").map(entry => entry.textContent))
      .toEqual(["Choose a feat: none of its options is available here"]);
  });
});
