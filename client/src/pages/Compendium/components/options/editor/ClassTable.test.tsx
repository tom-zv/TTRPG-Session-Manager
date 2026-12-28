import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionAuthoring, PcCatalogOptionDetail, PcCatalogOptionInput, PcCatalogReferenceInput } from "shared/DTO/pcCatalog/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { useCompendiumUrl } from "../../../hooks/useCompendiumUrl.js";
import type { PcCatalogWriteOutcome } from "../../pcSheet/catalogAdapter.js";
import { PcCatalogAdapterContext } from "../../pcSheet/catalogAdapter.js";
import { OptionLibrary } from "../../pcSheet/features/OptionLibrary.js";
import { catalogOptions, createFakeCatalog } from "../../pcSheet/testSupport/catalogFixtures.js";
import { runeWarden } from "./model/optionDraft.fixtures.js";
import { dropOptionSlot } from "./optionDraftStore.js";

// Load the editor before the first table query so its wait only covers rendering the draft.
import "./OptionEditor.js";

const WARDEN = 90;

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  dropOptionSlot();
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    // The page looks up the class's starting gear once a save closes the editor.
    http.post("/api/dnd5e/items/resolve", () => json({ results: [] })),
  );
});

function Host() {
  const { section, selection, select } = useCompendiumUrl(true);
  return section === "options" ? <OptionLibrary mode="library" layout="wide" selectedId={selection.options} onSelect={id => select("options", id)} /> : null;
}

const identity = ({ id, kind, name, source, origin }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin });

/** A stored option as the server answers it: links carry the linked options' names. */
function stored(id: number, authoring: PcCatalogOptionAuthoring, known: readonly PcCatalogOptionDetail[], revision = 1): PcCatalogOptionDetail {
  const { kind, name, source, sections, metadata, references, parentId } = authoring;
  const byId = (optionId: number) => known.find(entry => entry.id === optionId);
  const parent = parentId === undefined ? undefined : byId(parentId);
  return {
    id, kind, name, source, origin: "homebrew", sections, metadata, choices: [], authoring, revision,
    references: references.flatMap(({ optionId, ...rest }) => {
      const option = byId(optionId);
      return option ? [{ ...rest, option: identity(option) }] : [];
    }),
    ...(parent ? { parent: identity(parent) } : {}),
    placement: { campaignId: 1, hidden: false },
  };
}

const feature = (id: number, name: string, parentId: number, kind: "classFeature" | "subclassFeature" = "classFeature"): PcCatalogOptionDetail =>
  ({ id, kind, name, source: "TST", origin: "homebrew", sections: [{ text: `${name}.` }], metadata: {}, choices: [], references: [], placement: { campaignId: 1, hidden: false }, level: 1, parent: { id: parentId, kind: "class", name: "", source: "TST", origin: "homebrew" } });

/** Rune Warden with its two progression features named; every save answers with the saved option, unless `answer` says otherwise. */
function open(route: string, answer?: (kind: "create" | "update", call: number) => PcCatalogWriteOutcome | undefined, extra: PcCatalogOptionDetail[] = []) {
  const features = [feature(81, "Warding Rune", WARDEN), feature(82, "Warden's Path", WARDEN)];
  const known = [...catalogOptions(), ...features, ...extra];
  const warden = stored(WARDEN, runeWarden(), known);
  let updates = 0;
  const createdIds: number[] = [];
  const catalog = createFakeCatalog({
    gm: true,
    options: [...known, warden],
    answer: ({ kind, id }) => {
      if (kind === "visibility") return undefined;
      if (kind === "update") updates += 1;
      const answered = answer?.(kind, updates);
      if (answered || kind !== "update" || id !== WARDEN) return answered;
      // The server's answer: the saved option, its links named from the catalog as it is now.
      const input = catalog.calls.updates.at(-1)?.input as PcCatalogOptionInput;
      const authoring: PcCatalogOptionAuthoring = {
        ...input, source: input.source ?? "TST", sections: input.sections ?? [], metadata: input.metadata ?? {}, choices: input.choices ?? [], references: input.references ?? [],
      };
      const created = catalog.calls.creates.map((entry, index) => feature(createdIds[index], entry.name, WARDEN));
      return { kind: "ok", detail: stored(WARDEN, authoring, [...known, ...created], 1 + updates) };
    },
  });
  const create = catalog.adapter.create;
  catalog.adapter.create = async input => {
    const outcome = await create(input);
    if (outcome.kind === "ok" && outcome.detail) createdIds.push(outcome.detail.id);
    return outcome;
  };
  const user = userEvent.setup();
  renderWithProviders(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Host /></PcCatalogAdapterContext.Provider>,
    { user: testUser(), campaigns: [testCampaign()], route },
  );
  return { catalog, user, createdIds };
}

const table = () => within(screen.getByRole("group", { name: "Features by level" }));
const levelFeatures = (level: number) => {
  const list = table().queryByRole("list", { name: `Level ${level} features` });
  return list ? within(list).getAllByRole("listitem").map(item => item.querySelector("span + span")?.textContent) : [];
};
const progression = (references: readonly PcCatalogReferenceInput[] | undefined) =>
  (references ?? []).filter(reference => reference.relation === "progression").map(({ optionId, level }) => ({ optionId, level }));
const others = (references: readonly PcCatalogReferenceInput[] | undefined) =>
  (references ?? []).flatMap((reference, index) => reference.relation === "progression" ? [] : [{ index, reference }]);

async function createInline(user: UserEvent, name: string, level: number) {
  await user.click(table().getByRole("button", { name: "New class feature…" }));
  const form = within(screen.getByRole("form", { name: "New class feature" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), name);
  await user.clear(form.getByRole("textbox", { name: "Level" }));
  await user.type(form.getByRole("textbox", { name: "Level" }), String(level));
  await user.type(form.getByRole("textbox", { name: "Text" }), "Runes answer you.");
  await user.click(form.getByRole("button", { name: "Create class feature" }));
}

describe("Class table", () => {
  test("rows show the stored features by level, the subclass level and the computed columns", async () => {
    open(`/compendium?option=${WARDEN}&edit=1`);
    await screen.findByRole("group", { name: "Features by level" });
    expect(levelFeatures(1)).toEqual(["Warding Rune"]);
    expect(levelFeatures(3)).toEqual(["Warden's Path"]);
    expect(table().getByRole("rowheader", { name: /^3\s*Subclass$/ })).toBeInTheDocument();
    for (const header of ["PB", "Cantrips", "Prepared", "1st", "2nd", "Rune Power", "Surge", "Luck"]) {
      expect(table().getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
    expect(table().queryByRole("columnheader", { name: "5th" })).not.toBeInTheDocument();
  });

  test("the computed columns follow the rules in the draft", async () => {
    const { user } = open(`/compendium?option=${WARDEN}&edit=1`);
    await screen.findByRole("group", { name: "Features by level" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Spellcasting progression" }), "half caster");
    // A half caster reaches level 5 slots at class level 17.
    expect(await table().findByRole("columnheader", { name: "5th" })).toBeInTheDocument();
  });

  test("a new feature is created, then the class is saved with it in its level, and the editor stays open", async () => {
    const { catalog, user, createdIds } = open(`/compendium?option=${WARDEN}&edit=1`);
    await screen.findByRole("group", { name: "Features by level" });
    await createInline(user, "Rune Lore", 3);
    await waitFor(() => expect(catalog.calls.updates).toHaveLength(1));
    expect(catalog.calls.creates).toEqual([expect.objectContaining({
      kind: "classFeature", name: "Rune Lore", parentId: WARDEN, level: 3, source: "TST", sections: [{ text: "Runes answer you." }],
    })]);
    const [{ input }] = catalog.calls.updates;
    expect(progression(input.references)).toEqual([{ optionId: 82, level: 3 }, { optionId: 81, level: 1 }, { optionId: createdIds[0], level: 3 }]);
    expect(others(input.references)).toEqual(others(runeWarden().references));
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Rune Warden");
    await waitFor(() => expect(levelFeatures(3)).toEqual(["Warden's Path", "Rune Lore"]));
    expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument();
  });

  test("a failed class save keeps the created feature in the table and Retry saves it", async () => {
    const { catalog, user, createdIds } = open(`/compendium?option=${WARDEN}&edit=1`, (kind, call) =>
      kind === "update" && call === 1 ? { kind: "failed", message: "The server is unreachable." } : undefined);
    await screen.findByRole("group", { name: "Features by level" });
    await createInline(user, "Rune Lore", 2);
    const alert = await screen.findByText(/was not saved/);
    expect(alert).toHaveTextContent("“Rune Lore” was created and is in the table at level 2, but Rune Warden was not saved: The server is unreachable.");
    expect(levelFeatures(2)).toEqual(["Rune Lore"]);
    expect(catalog.calls.creates).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(catalog.calls.updates).toHaveLength(2));
    expect(progression(catalog.calls.updates[1].input.references)).toContainEqual({ optionId: createdIds[0], level: 2 });
    expect(catalog.calls.creates).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument());
  });

  test("creating a feature cannot confirm an overwrite, but Retry save can", async () => {
    const conflict = { code: "stale-option" as const, revision: 3, authoring: { ...runeWarden(), name: "Other Warden" } };
    const { catalog, user } = open(`/compendium?option=${WARDEN}&edit=1`, (kind, call) =>
      kind === "update" && call <= 2 ? { kind: "failed", message: "Changed", conflict } : undefined);
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "!");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/overwrite revision 3/i);
    await createInline(user, "Rune Lore", 2);
    await user.click(await screen.findByRole("button", { name: "Retry save" }));
    expect(catalog.calls.updates.map(({ input }) => input.expectedRevision)).toEqual([1, 1, 3]);
    expect(catalog.calls.creates).toHaveLength(1);
    await waitFor(() => expect(levelFeatures(2)).toEqual(["Rune Lore"]));
  });

  test("moving and reordering features changes only their levels and order, and other links stay", async () => {
    const { catalog, user } = open(`/compendium?option=${WARDEN}&edit=1`);
    await screen.findByRole("group", { name: "Features by level" });
    const level = table().getByRole("textbox", { name: "Warding Rune level" });
    await user.clear(level);
    await user.type(level, "3{Enter}");
    expect(levelFeatures(1)).toEqual([]);
    expect(levelFeatures(3)).toEqual(["Warden's Path", "Warding Rune"]);
    await user.click(table().getByRole("button", { name: "Move Warding Rune up" }));
    expect(levelFeatures(3)).toEqual(["Warding Rune", "Warden's Path"]);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.calls.updates).toHaveLength(1));
    const { references } = catalog.calls.updates[0].input;
    expect(progression(references)).toEqual([{ optionId: 81, level: 3 }, { optionId: 82, level: 3 }]);
    expect(others(references)).toEqual(others(runeWarden().references));
  });

  test("dragging a feature onto another level's row moves it there", async () => {
    const { catalog, user } = open(`/compendium?option=${WARDEN}&edit=1`);
    await screen.findByRole("group", { name: "Features by level" });
    const data = new Map<string, string>();
    const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "", setDragImage: () => {}, dropEffect: "move", effectAllowed: "all" };
    const dragged = within(table().getByRole("list", { name: "Level 1 features" })).getByRole("listitem");
    fireEvent.dragStart(dragged, { dataTransfer });
    // The level 5 row's features cell (the header row comes first).
    fireEvent.drop(within(table().getAllByRole("row")[5]).getAllByRole("cell")[1], { dataTransfer });
    await waitFor(() => expect(levelFeatures(5)).toEqual(["Warding Rune"]));
    expect(levelFeatures(1)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.calls.updates).toHaveLength(1));
    expect(progression(catalog.calls.updates[0].input.references)).toEqual([{ optionId: 82, level: 3 }, { optionId: 81, level: 5 }]);
  });

  test("a subclass shows only its own features, with its class's subclass level marked", async () => {
    const runeguard = stored(95, {
      kind: "class", name: "Runeguard", source: "TST", sections: [{ text: "A guard." }], metadata: {}, choices: [],
      references: [{ relation: "progression", optionId: 97, level: 3, grantsSubclass: true }, { relation: "progression", optionId: 98, level: 1 }],
    }, [feature(97, "Runeguard Path", 95), feature(98, "Rune Sight", 95)]);
    const stonebound = stored(96, {
      kind: "subclass", name: "Stonebound", source: "TST", sections: [{ text: "Stone." }], metadata: {}, choices: [], parentId: 95,
      references: [{ relation: "progression", optionId: 99, level: 6 }],
    }, [runeguard, feature(99, "Stone Skin", 96, "subclassFeature")]);
    open("/compendium?option=96&edit=1", undefined, [runeguard, stonebound, feature(99, "Stone Skin", 96, "subclassFeature")]);
    await screen.findByRole("group", { name: "Features by level" });
    expect(await table().findByText("Runeguard chooses its subclass at level 3.")).toBeInTheDocument();
    expect(table().getByRole("rowheader", { name: /^3\s*Subclass level$/ })).toBeInTheDocument();
    expect(table().getAllByRole("list")).toHaveLength(1);
    expect(levelFeatures(6)).toEqual(["Stone Skin"]);
    expect(table().getByRole("button", { name: "New subclass feature…" })).toBeInTheDocument();
  });
});
