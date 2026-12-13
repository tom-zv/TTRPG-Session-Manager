import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_IDS, catalogOption, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { CATALOG_FEATURE_IDS, catalogNeris, NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { useFeatureEditing } from "./FeatureEditing.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function Controls({ id }: { id: PcFeatureId }) {
  const { sheet } = usePcSheetAdapter();
  const { edit, choices, uses, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.id === id)!, () => {});
  return <>{edit}{choices}{uses}{panel}</>;
}

function renderControls(sheet: PcSheet, id: PcFeatureId, gm = false) {
  const catalog = createFakeCatalog({ gm });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={id} /></PcCatalogAdapterContext.Provider>, { sheet },
  );
  const saved = () => recorder.saves.at(-1)!.build;
  return { catalog, recorder, saved, feature: () => saved().features.find(entry => entry.id === id)! };
}

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Edit feature" }));
  return within(screen.getByRole("dialog"));
};
const acolyte = catalogNeris.build.features.find(entry => entry.id === CATALOG_FEATURE_IDS.acolyte)!;

describe("Editing an acquired feature", () => {
  test("custom text on a catalog feature keeps its link, choices and original text, and can be restored", async () => {
    const user = userEvent.setup();
    const { catalog, recorder, feature } = renderControls(catalogNeris, acolyte.id, true);
    let dialog = await open(user);
    expect(dialog.getByRole("note")).toHaveTextContent(/character’s copy of Acolyte/);
    expect(dialog.getByRole("textbox", { name: "Source label" })).toHaveAttribute("readonly");
    await user.click(dialog.getByRole("button", { name: "Add section" }));
    await user.type(dialog.getByRole("textbox", { name: "Section 2 title" }), "Temple Ties");
    await user.type(dialog.getByRole("textbox", { name: "Section 2" }), "You have a home there.");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(feature()).toEqual({
      ...acolyte, paragraphs: [...acolyte.paragraphs, "Temple Ties. You have a home there."], sourceParagraphs: acolyte.paragraphs,
    });

    dialog = await open(user);
    await user.click(dialog.getByRole("button", { name: "Restore original text" }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(feature()).toEqual(acolyte);
    expect(recorder.saves).toHaveLength(2);
    expect(catalog.calls.updates.length + catalog.calls.creates.length).toBe(0);
  });

  test("details, text and uses of a local feature save as one build change that keeps its pool", async () => {
    const user = userEvent.setup();
    const { recorder, saved, feature } = renderControls(nerisVoss, NERIS_IDS.magicalCunning);
    const before = nerisVoss.build.features.find(entry => entry.id === NERIS_IDS.magicalCunning)!;
    const dialog = await open(user);
    await user.selectOptions(dialog.getByRole("combobox", { name: "Category" }), "other");
    await user.clear(dialog.getByRole("textbox", { name: "Action note" }));
    const text = dialog.getByRole("textbox", { name: "Section 1" });
    await user.clear(text);
    await user.type(text, "A new rite.");
    const uses = dialog.getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "3");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(recorder.saves).toHaveLength(1);
    expect(feature()).toMatchObject({ category: "other", poolIds: before.poolIds, source: before.source });
    expect(feature().paragraphs[0]).toContain("A new rite.");
    expect(feature()).not.toHaveProperty("actionLabel");
    expect(saved().pools).toEqual(nerisVoss.build.pools.map(pool => (pool.id === NERIS_IDS.magicalCunningPool ? { ...pool, capacity: 3 } : pool)));
  });

  test("choices changed in the editor save with the other details", async () => {
    const user = userEvent.setup();
    const { recorder, feature } = renderControls(catalogNeris, acolyte.id);
    const dialog = await open(user);
    await user.type(dialog.getByRole("textbox", { name: "Name" }), " Elder");
    await user.click(dialog.getByRole("button", { name: "Edit choices" }));
    await user.click(dialog.getByRole("button", { name: /^Intelligence/ }));
    await user.click(dialog.getByRole("button", { name: /^Charisma/ }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(recorder.saves).toHaveLength(1);
    expect(feature()).toMatchObject({ name: "Acolyte Elder", paragraphs: acolyte.paragraphs, source: acolyte.source });
    expect(feature().choices[0].selections.map(pick => pick.key)).toEqual(["wis", "cha"]);
  });

  test("Escape asks before dropping a changed draft", async () => {
    const user = userEvent.setup();
    const { recorder } = renderControls(nerisVoss, NERIS_IDS.magicalCunning);
    const dialog = await open(user);
    await user.type(dialog.getByRole("textbox", { name: "Section 1" }), " More.");
    await user.keyboard("{Escape}");
    await user.click(dialog.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
  });
});

test.each([
  ["has no choices", CATALOG_IDS.fighter],
  ["is no longer available", 99999],
])("Edit choices is not offered when the catalog option %s", async (_, catalogId) => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(catalogNeris, { build: {
    ...catalogNeris.build,
    features: catalogNeris.build.features.map(entry => (entry.id === acolyte.id ? { ...entry, source: { ...entry.source, catalogId } } : entry)),
  } });
  renderControls(sheet, acolyte.id);
  expect(screen.queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
  const dialog = await open(user);
  expect(dialog.queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
});

// 05-R4: Features → Edit feature → Edit choices offers what direct Edit choices offers: a progression pick's live family
// less what the feature's own option grants outright, never a hidden target.
describe("a held option's progression pick leaves out its own grant on both editing routes", () => {
  const discipline = (id: number, name: string, hidden = false) => catalogOption({
    id, kind: "optionalFeature", name, source: "HB", origin: "homebrew", families: ["ED"], placement: { campaignId: 1, hidden }, sections: [{ text: `${name}.` }],
  });
  const attunement = discipline(931, "Elemental Attunement");
  const fangs = discipline(932, "Fangs of the Fire Snake");
  const gong = discipline(933, "Gong of the Summit", true);
  const link = ({ id, kind, name, source, origin, families }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin, families });
  const student = catalogOption({
    id: 930, kind: "feat", name: "Element Student", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false },
    sections: [{ text: "Attune, then learn one discipline." }],
    references: [{ relation: "grant", option: link(attunement) }],
    choices: [{ kind: "optionalFeature", key: "optionalfeatureProgression-1-*", label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] } }],
  });
  const STUDENT = "feature-student" as PcFeatureId;
  const held: PcFeature = {
    id: STUDENT, name: "Element Student", source: { name: "Element Student", catalogId: student.id, catalogRevision: 1 }, category: "feat",
    choices: [], paragraphs: ["Attune, then learn one discipline."],
  };
  const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, features: [...nerisVoss.build.features, held] } });
  const render = (references = student.references) => {
    const catalog = createFakeCatalog({ options: [...catalogOptions(), { ...student, references }, attunement, fangs, gong] });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={STUDENT} /></PcCatalogAdapterContext.Provider>, { sheet },
    );
    return recorder;
  };
  const offered = async (scope: ReturnType<typeof within>) => {
    await scope.findByRole("checkbox", { name: /Fangs of the Fire Snake/ });
    return scope.getAllByRole("checkbox", { name: /Elemental Attunement|Fangs of the Fire Snake|Gong of the Summit/ }).map((box: HTMLElement) => box.getAttribute("aria-label"));
  };

  test("Edit feature → Edit choices offers Fangs, not the granted Attunement or a hidden discipline, and saves Fangs", async () => {
    const user = userEvent.setup();
    const recorder = render();
    const dialog = await open(user);
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    expect(await offered(dialog)).toEqual(["Fangs of the Fire Snake"]);
    await user.click(dialog.getByRole("checkbox", { name: /Fangs of the Fire Snake/ }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.features.find(entry => entry.id === STUDENT)?.choices)
      .toEqual([{ key: "optionalfeatureProgression-1-*", selections: [expect.objectContaining({ catalogId: fangs.id })] }]);
  });

  test("direct Edit choices offers the same", async () => {
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    expect(await offered(within(screen.getByRole("form", { name: "Edit choices for Element Student" })))).toEqual(["Fangs of the Fire Snake"]);
  });

  test("without the grant, Edit feature → Edit choices offers Attunement too", async () => {
    const user = userEvent.setup();
    render([]);
    const dialog = await open(user);
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    expect(await offered(dialog)).toEqual(["Elemental Attunement", "Fangs of the Fire Snake"]);
  });
});
