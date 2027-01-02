import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcFeatureChoice, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_IDS, catalogOption, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { CATALOG_FEATURE_IDS, catalogNeris, NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { AcquireOptionForm } from "./AcquireOptionForm.js";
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

  test("a text written back to the words of the acquired one is the acquired text again, with its links", async () => {
    const user = userEvent.setup();
    const linked = ["You can {@rule Dodge|XPHB|action} here."];
    const sheet = reprojectSheet(catalogNeris, { build: { ...catalogNeris.build, features: catalogNeris.build.features.map(entry =>
      entry.id === acolyte.id ? { ...entry, paragraphs: ["My own rule."], sourceParagraphs: linked } : entry) } });
    const { feature } = renderControls(sheet, acolyte.id, true);
    const dialog = await open(user);
    const text = dialog.getByRole("textbox", { name: "Section 1" });
    await user.clear(text);
    await user.type(text, "You can Dodge here.");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(feature()).toEqual({ ...acolyte, paragraphs: linked });
  });

  describe("a text with links from the import", () => {
    const dodge = "Take the {@rule Dodge|XPHB|action} action while {@condition prone|XPHB|Prone}, or cast {@spell Light|XPHB}.";
    const rage = "Rage. As {@option Rage|XPHB|classFeature|rage} says.";
    const shown = "Take the Dodge action while Prone, or cast {@spell Light|XPHB}.";
    const withText = (text: Partial<PcFeature>) => reprojectSheet(catalogNeris, { build: { ...catalogNeris.build,
      features: catalogNeris.build.features.map(entry => entry.id === acolyte.id ? { ...entry, ...text } : entry) } });

    test("shows words, and a save of another field keeps the links", async () => {
      const user = userEvent.setup();
      const { feature } = renderControls(withText({ paragraphs: [dodge, rage] }), acolyte.id, true);
      const dialog = await open(user);
      expect(dialog.getByRole("textbox", { name: "Section 1" })).toHaveValue(shown);
      expect(dialog.getByRole("textbox", { name: "Section 2" })).toHaveValue("As rage says.");
      await user.type(dialog.getByRole("textbox", { name: "Action note" }), "1 minute");
      await user.click(dialog.getByRole("button", { name: "Save changes" }));
      expect(feature()).toEqual({ ...acolyte, paragraphs: [dodge, rage], actionLabel: "1 minute" });
    });

    test("a changed section is custom, its neighbour keeps its links, and one typed back is no change", async () => {
      const user = userEvent.setup();
      const { feature } = renderControls(withText({ paragraphs: [dodge, rage] }), acolyte.id, true);
      const dialog = await open(user);
      const second = dialog.getByRole("textbox", { name: "Section 2" });
      await user.type(second, "!");
      expect(dialog.getByRole("button", { name: "Save changes" })).toBeEnabled();
      await user.type(second, "{Backspace}");
      expect(dialog.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await user.type(second, " Twice.");
      await user.click(dialog.getByRole("button", { name: "Save changes" }));
      expect(feature()).toEqual({ ...acolyte, paragraphs: [dodge, "Rage. As rage says. Twice."], sourceParagraphs: [dodge, rage] });
    });

    test("custom text shows the tags its player wrote, and restoring shows words and saves the links", async () => {
      const user = userEvent.setup();
      const own = "Call {@creature Wolf|XMM}.";
      const { feature } = renderControls(withText({ paragraphs: [own], sourceParagraphs: [dodge] }), acolyte.id, true);
      const dialog = await open(user);
      expect(dialog.getByRole("textbox", { name: "Section 1" })).toHaveValue(own);
      await user.click(dialog.getByRole("button", { name: "Restore original text" }));
      expect(dialog.getByRole("textbox", { name: "Section 1" })).toHaveValue(shown);
      await user.click(dialog.getByRole("button", { name: "Save changes" }));
      expect(feature()).toEqual({ ...acolyte, paragraphs: [dodge] });
    });

    test("custom text brought back to what the editor shows is the acquired text again", async () => {
      const user = userEvent.setup();
      const { feature } = renderControls(withText({ paragraphs: [`${shown} Mine.`], sourceParagraphs: [dodge] }), acolyte.id, true);
      const dialog = await open(user);
      await user.type(dialog.getByRole("textbox", { name: "Section 1" }), "{Backspace>6/}");
      await user.click(dialog.getByRole("button", { name: "Save changes" }));
      expect(feature()).toEqual({ ...acolyte, paragraphs: [dodge] });
    });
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

  test.each(["Edit choices", "Edit feature"])("%s keeps a refused pick editable and sends the replacement with its own owner", async route => {
    const user = userEvent.setup();
    const other = discipline(934, "Water Whip");
    const { adapter } = createFakeCatalog({ options: [student, attunement, fangs, other] });
    const key = student.choices[0].key;
    adapter.useEligible = ({ choice, picks, ids, includeUnmet, q }) => {
      const bound = choice?.owner === `feature:${STUDENT}` && choice.key === key && choice.optionId === student.id;
      const own = picks?.some(pick => pick.owner === choice?.owner && pick.key === key && pick.targetId === fangs.id);
      const rows = !bound || (!ids && own) ? [] : ids
        ? [fangs, other].filter(entry => ids.includes(entry.id))
        : q && includeUnmet ? [fangs] : [other];
      return { status: "ready", retry: () => {}, data: {
        rows, limit: 100, total: rows.length, offset: 0, unmetHidden: !includeUnmet,
        unmetIds: rows.includes(fangs) && (!ids || own) ? [fangs.id] : [],
      } };
    };
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={adapter}><Controls id={STUDENT} /></PcCatalogAdapterContext.Provider>,
      { sheet, saveBuild: change => {
        const index = change.build.features.findIndex(entry => entry.id === STUDENT);
        const path = `build.features.${index}.choices.0`;
        return { kind: "invalid", issues: [{ path: `${path}.selections.0.catalogId`, message: "The option is not available." }] };
      } },
    );
    if (route === "Edit feature") await open(user);
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    expect(await screen.findByText(/Some options need prerequisites/)).toBeVisible();
    const search = screen.getByRole("searchbox");
    await user.type(search, "Fangs");
    await user.click(screen.getByRole("checkbox", { name: fangs.name }));
    await user.clear(search);
    expect(screen.getByText("Prerequisite not met")).toBeVisible();
    const save = screen.getByRole("button", { name: route === "Edit choices" ? "Save choices" : "Save changes" });
    await user.click(save);
    expect(await screen.findByText(/Fangs of the Fire Snake is no longer available/)).toBeVisible();
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: other.name }));
    await user.click(save);
    expect(recorder.saves[1].build.features.find(feature => feature.id === STUDENT)?.choices[0].selections[0].catalogId).toBe(other.id);
  });

  test("replacing a refused nested pick clears both the warning and the generic refusal in Add", async () => {
    const user = userEvent.setup();
    const parent = catalogOption({
      id: 935, name: "Element Training", kind: "feat", source: "HB", origin: "homebrew",
      sections: [{ text: "Choose a discipline." }], references: [{ relation: "grant", option: link(student) }],
    });
    const other = discipline(934, "Water Whip");
    const { adapter } = createFakeCatalog({ options: [parent, student, attunement, fangs, other] });
    adapter.useEligible = ({ choice }) => {
      const rows = choice?.optionId === student.id && choice.owner.startsWith("feature:") && choice.key === student.choices[0].key ? [fangs, other] : [];
      return { status: "ready", retry: () => {}, data: { rows, limit: 100, total: rows.length, offset: 0, unmetHidden: false, unmetIds: [] } };
    };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={adapter}>
        <AcquireOptionForm detail={parent} onDone={() => {}} onCancel={() => {}} />
      </PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss, saveBuild: change => {
        const index = change.acquire?.findIndex(request => request.optionId === student.id);
        return { kind: "invalid", issues: [{ path: `acquire.${index}.selections.0.selections.0.catalogId`, message: "The option is not available." }] };
      } },
    );
    const box = await screen.findByRole("checkbox", { name: fangs.name });
    await user.click(box);
    const save = screen.getByRole("button", { name: "Add to character" });
    await user.click(save);
    expect(await screen.findByText(/Fangs of the Fire Snake is no longer available/)).toBeVisible();
    expect(save).toBeDisabled();
    await user.click(box);
    await user.click(screen.getByRole("checkbox", { name: other.name }));
    expect(save).toBeEnabled();
    expect(screen.queryByText(/Fangs of the Fire Snake is no longer available/)).not.toBeInTheDocument();
    expect(screen.queryByText("The option is not available.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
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

// 09-R2: a feature's typed training answer (a catalog manual fallback of two tools) saves through Edit choices and Edit feature
// with one stable key per value, and every new value is acquired as a training line the server applies and judges.
describe("a typed training answer on both editing routes", () => {
  const kit = catalogOption({
    id: 940, kind: "feat", name: "Field Kit", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false }, sections: [{ text: "Two tools." }],
    choices: [
      { kind: "manual", key: "tools", label: "Field tools", text: "Name two tools.", training: { kind: "tool", count: 2 } },
      { kind: "manual", key: "motto", label: "Motto", text: "Your motto." },
    ],
  });
  const KIT = "feature-kit" as PcFeatureId;
  const held = (choices: PcFeature["choices"]): PcFeature => ({
    id: KIT, name: "Field Kit", source: { name: "Field Kit", catalogId: kit.id, catalogRevision: 1 }, category: "feat", choices, paragraphs: ["Two tools."],
  });
  const sheetWith = (choices: PcFeature["choices"], tools: string[]) => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build, training: { ...nerisVoss.build.training, tools }, features: [...nerisVoss.build.features, held(choices)],
  } });
  const render = (sheet: PcSheet) => {
    const catalog = createFakeCatalog({ options: [...catalogOptions(), kit] });
    return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={KIT} /></PcCatalogAdapterContext.Provider>, { sheet }).recorder;
  };
  const stored = [{ key: "horn", label: "Horn" }];
  const type = async (user: ReturnType<typeof userEvent.setup>, scope: ReturnType<typeof within>, text: string) => {
    const box = await scope.findByRole("textbox", { name: "Name two tools." });
    await user.clear(box);
    await user.type(box, text.replace(/\n/g, "{Enter}"));
  };

  test("Edit choices: Horn and Viol save under their own keys and only Viol is acquired", async () => {
    const user = userEvent.setup();
    const recorder = render(sheetWith([{ key: "tools", selections: stored }], ["Horn"]));
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(screen.getByRole("form", { name: "Edit choices for Field Kit" }));
    await type(user, form, "Horn\nhorn\nViol");
    await user.click(form.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.features.find(entry => entry.id === KIT)?.choices)
      .toEqual([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }]);
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: kit.id, featureId: KIT, selections: [{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }],
      keys: [`${kit.id}:training:choice.tools.viol`],
    }]);
  });

  test("Add: the new feature carries Horn and Viol under their own keys and the request holds a line for each", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [...catalogOptions(), kit] });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <AcquireOptionForm detail={kit} onDone={() => {}} onCancel={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet: sheetWith([], []) });
    await type(user, within(await screen.findByRole("form", { name: "Add Field Kit" })), "Horn\nhorn\nViol");
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const added = recorder.saves[0].build.features.at(-1)!;
    expect(added.choices).toEqual([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }]);
    expect(recorder.saves[0].acquire?.[0].keys).toEqual(expect.arrayContaining([`${kit.id}:training:choice.tools.horn`, `${kit.id}:training:choice.tools.viol`]));
  });

  test("09-R8: Hebrew, mixed-script and long common-prefix names are each one pick under a valid key, and the request passes validation", async () => {
    const prefix = "Ensemble ".repeat(14);
    const names = ["חליל", "תוף", "Horn חליל", `${prefix}one`, `${prefix}two`];
    const longDigits = "a".repeat(200);
    for (const pair of [names.slice(0, 2), names.slice(2, 3).concat(names.slice(1, 2)), names.slice(3), ["🎵", "🎹"], ["!!!", "🎵"], [`${longDigits}32531`, `${longDigits}3253`]]) {
      const user = userEvent.setup();
      const catalog = createFakeCatalog({ options: [...catalogOptions(), kit] });
      const { recorder, unmount } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
        <AcquireOptionForm detail={kit} onDone={() => {}} onCancel={() => {}} />
      </PcCatalogAdapterContext.Provider>, { sheet: sheetWith([], []) });
      const form = within(await screen.findByRole("form", { name: "Add Field Kit" }));
      // Exercise key generation without scheduling hundreds of keystrokes for the long prefixes.
      fireEvent.change(await form.findByRole("textbox", { name: "Name two tools." }), { target: { value: pair.join("\n") } });
      await user.click(screen.getByRole("button", { name: "Add to character" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      const save = recorder.saves[0];
      const selections = save.build.features.at(-1)!.choices![0].selections;
      expect(selections.map(entry => entry.label)).toEqual(pair);
      expect(new Set(selections.map(entry => entry.key)).size).toBe(2);
      for (const entry of selections) expect(entry.key.length > 0 && entry.key.length <= 64).toBe(true);
      expect(save.acquire?.[0].keys).toEqual(selections.map(entry => `${kit.id}:training:choice.tools.${entry.key}`));
      expect(validatePcBuildSave(save).ok).toBe(true);
      unmount();
    }
  });

  test("Edit feature: only Viol typed replaces Horn and acquires Viol, the same request", async () => {
    const user = userEvent.setup();
    const recorder = render(sheetWith([{ key: "tools", selections: stored }], ["Horn"]));
    const dialog = await open(user);
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    await type(user, dialog, "Viol");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([expect.objectContaining({
      optionId: kit.id, featureId: KIT, selections: [{ key: "tools", selections: [{ key: "viol", label: "Viol" }] }], keys: [`${kit.id}:training:choice.tools.viol`],
    })]);
  });

  test("a first answer of two values through Edit feature is acquired whole", async () => {
    const user = userEvent.setup();
    const recorder = render(sheetWith([], []));
    const dialog = await open(user);
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    await type(user, dialog, "Horn\nViol");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.[0].keys).toEqual([`${kit.id}:training:choice.tools.horn`, `${kit.id}:training:choice.tools.viol`]);
  });

  test("an invalid typed skill is refused with its destination's message and nothing saves", async () => {
    const user = userEvent.setup();
    const skills = catalogOption({
      id: 941, kind: "feat", name: "Quick Study", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false }, sections: [{ text: "A skill." }],
      choices: [{ kind: "manual", key: "skill", label: "Study", text: "Name a skill.", training: { kind: "skill", count: 1 } }],
    });
    const study: PcFeature = { id: KIT, name: "Quick Study", source: { name: "Quick Study", catalogId: skills.id, catalogRevision: 1 }, category: "feat", choices: [], paragraphs: [] };
    const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, features: [...nerisVoss.build.features, study] } });
    const catalog = createFakeCatalog({ options: [...catalogOptions(), skills] });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={KIT} /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(screen.getByRole("form", { name: "Edit choices for Quick Study" }));
    await user.type(await form.findByRole("textbox", { name: "Name a skill." }), "Underwater basket");
    await user.click(form.getByRole("button", { name: "Save choices" }));
    expect(await form.findByText("Type a skill's name.")).toBeVisible();
    expect(recorder.saves).toHaveLength(0);
  });

  test("a plain note changed beside the tools is no acquisition", async () => {
    const user = userEvent.setup();
    const recorder = render(sheetWith([{ key: "tools", selections: stored }, { key: "motto", selections: [{ key: "manual", label: "Old" }] }], ["Horn"]));
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(screen.getByRole("form", { name: "Edit choices for Field Kit" }));
    const note = await form.findByRole("textbox", { name: "Your motto." });
    await user.clear(note);
    await user.type(note, "New");
    await user.click(form.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toBeUndefined();
    expect(recorder.saves[0].build.features.find(entry => entry.id === KIT)?.choices)
      .toEqual([{ key: "tools", selections: stored }, { key: "motto", selections: [{ key: "manual", label: "New" }] }]);
  });
});

// 09-R4, R3: a training substitute is asked of the copy being acquired or edited, never of another copy of the same option, and a kept
// pick whose trigger is gone is left as it is on both editing routes (policy 1).
describe("training substitutes by owner and by trigger", () => {
  const tool = (label: string) => ({ category: "tool" as const, value: `tool:${label.toLowerCase()}`, label, eligibility: "untrained" as const });
  const luthier = catalogOption({
    id: 950, kind: "feat", name: "Luthier", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false }, sections: [{ text: "Strings." }],
    metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", source: "HB", grantId: "tool-lute" }, { kind: "tool", value: "drum", label: "Drum", source: "HB", grantId: "tool-drum" }] },
    choices: [
      { kind: "proficiency", key: "lute-instead", label: "Instead of Lute", count: 1, substituteFor: "tool-lute", values: [tool("Harp"), tool("Viol"), tool("Fife")] },
      { kind: "proficiency", key: "drum-instead", label: "Instead of Drum", count: 1, substituteFor: "tool-drum", values: [tool("Harp"), tool("Viol"), tool("Fife")] },
    ],
  });
  const FIRST = "feature-first" as PcFeatureId;
  const SECOND = "feature-second" as PcFeatureId;
  const copy = (id: PcFeatureId, applied: string[], choices: PcFeature["choices"]): PcFeature => ({
    id, name: "Luthier", source: { name: "Luthier", catalogId: luthier.id, catalogRevision: 1, applied }, category: "feat", choices, paragraphs: [],
  });
  const sheetOf = (features: PcFeature[], tools: string[]) => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build, training: { ...nerisVoss.build.training, tools }, features: [...nerisVoss.build.features, ...features],
  } });
  const catalogFor = () => createFakeCatalog({ options: [...catalogOptions(), luthier] });
  const asked = () => screen.queryAllByRole("group").map(group => group.querySelector("legend")?.textContent ?? "").filter(text => text.startsWith("Instead of"));

  test("a second copy is asked its substitute while the first copy's own grant holds the same value (09-R4)", async () => {
    // The first copy gave Lute and Drum itself; the character holds both. A second copy finds both held and asks both.
    const first = copy(FIRST, ["grant.tool-lute=tool:lute", "grant.tool-drum=tool:drum"], []);
    const catalog = catalogFor();
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <AcquireOptionForm detail={luthier} onDone={() => {}} onCancel={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet: sheetOf([first], ["Lute", "Drum"]) });
    expect(await screen.findByRole("group", { name: /Instead of Lute/ })).toBeVisible();
    expect(screen.getByRole("group", { name: /Instead of Drum/ })).toBeVisible();
  });

  test("a second copy with neither primary held asks nothing, and the first copy's answers are left alone", async () => {
    const first = copy(FIRST, ["grant.tool-lute=tool:lute", "grant.tool-drum=tool:drum"], []);
    const catalog = catalogFor();
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <AcquireOptionForm detail={luthier} onDone={() => {}} onCancel={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet: sheetOf([first], []) });
    await screen.findByRole("heading", { name: "Add Luthier" });
    expect(asked()).toEqual([]);
  });

  test("editing the first copy asks its own slots: none while its own grant is held, as before", async () => {
    const first = copy(FIRST, ["grant.tool-lute=tool:lute", "grant.tool-drum=tool:drum"], []);
    // The second copy found both held when it was taken, which its share marks record.
    const second = copy(SECOND, ["share.tool-lute=tool:lute", "share.tool-drum=tool:drum"], []);
    const catalog = catalogFor();
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={SECOND} /></PcCatalogAdapterContext.Provider>, { sheet: sheetOf([first, second], ["Lute", "Drum"]) });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Edit choices" }));
    expect(await screen.findByRole("group", { name: /Instead of Lute/ })).toBeVisible();
  });

  describe("a kept pick whose trigger is gone (09-R3)", () => {
    // Harp was chosen for Lute while the character held Lute; the other slot's Drum is still held with its own Viol.
    const kept = [{ key: "lute-instead", selections: [{ key: "tool:harp", label: "Harp" }] }, { key: "drum-instead", selections: [{ key: "tool:viol", label: "Viol" }] }];
    const sheet = (tools: string[]) => sheetOf([copy(SECOND, [], kept)], tools);
    const render = (tools: string[]) => renderSheet(
      <PcCatalogAdapterContext.Provider value={catalogFor().adapter}><Controls id={SECOND} /></PcCatalogAdapterContext.Provider>, { sheet: sheet(tools) },
    ).recorder;

    test("Edit choices flags the pick, offers no replacement, and keeps the other slot editable", async () => {
      const user = userEvent.setup();
      render(["Drum", "Harp", "Viol"]);
      await user.click(await screen.findByRole("button", { name: "Edit choices" }));
      const lute = within(await screen.findByRole("group", { name: /Instead of Lute/ }));
      expect(lute.getByText(/needs review/)).toBeVisible();
      expect(lute.getByRole("button", { name: /^Fife/ })).toBeDisabled();
      expect(lute.getByRole("button", { name: /^Harp/ })).toHaveAttribute("aria-pressed", "true");
      const drum = within(screen.getByRole("group", { name: /Instead of Drum/ }));
      expect(drum.queryByText(/needs review/)).not.toBeInTheDocument();
      expect(drum.getByRole("button", { name: /^Fife/ })).toBeEnabled();
    });

    test("Edit feature does the same, and the flag clears when the primary is held again", async () => {
      const user = userEvent.setup();
      const first = render(["Drum", "Harp", "Viol"]);
      const dialog = await open(user);
      await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
      expect(within(await dialog.findByRole("group", { name: /Instead of Lute/ })).getByRole("button", { name: /^Fife/ })).toBeDisabled();
      expect(first.saves).toHaveLength(0);
    });

    test("with the primary held again the slot edits normally", async () => {
      const user = userEvent.setup();
      render(["Lute", "Drum", "Harp", "Viol"]);
      await user.click(await screen.findByRole("button", { name: "Edit choices" }));
      const lute = within(await screen.findByRole("group", { name: /Instead of Lute/ }));
      expect(lute.queryByText(/needs review/)).not.toBeInTheDocument();
      expect(lute.getByRole("button", { name: /^Fife/ })).toBeEnabled();
    });
  });
});

// ─── 12-R4, R5: a held spell-package feat, edited in both held editors ──────────────────────────────────

describe("a held feat with alternative spell packages (12-R4, R5)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const pick = (id: string, key: string, level: number, gate?: number): PcCatalogChoice => ({
    kind: "spell", key, label: `Level ${level} spell`, count: 1, filter: { levels: [level], classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
    ...(gate !== undefined ? { level: gate } : {}),
  });
  const studied: PcCatalogOptionDetail = {
    id: 1800, kind: "feat", name: "Studied Initiate", source: "XPHB", origin: "imported", sections: [{ text: "Two traditions." }], references: [],
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "spells-1", label: "Spell package 1" }, { id: "spells-2", label: "Spell package 2" }] }],
      spellGroups: [{ id: "spells-1", label: "Spell package 1", branch: pkg("spells-1") }, { id: "spells-2", label: "Spell package 2", branch: pkg("spells-2") }],
    },
    choices: [
      pick("spells-1", "spells-1-known-1", 1), pick("spells-1", "spells-1-late", 2, 9), pick("spells-2", "spells-2-known-1", 2),
      { kind: "manual", key: "motto", label: "Motto", text: "Write one." },
    ],
  };
  const FEAT = "feature-studied" as PcFeatureId;
  const answer = (id: string): PcFeatureChoice => ({ key: "branch.spell-package", selections: [{ key: id, label: id === "spells-1" ? "Spell package 1" : "Spell package 2" }] });
  const spell = (key: string, name: string, spellId: number): PcFeatureChoice => ({ key, selections: [{ key: `new-spell-${spellId}`, label: name, spellId }] });
  const motto: PcFeatureChoice = { key: "motto", selections: [{ key: "manual", label: "Keep going" }] };
  const held = (choices: PcFeatureChoice[]): PcSheet => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    features: [...nerisVoss.build.features, { id: FEAT, name: "Studied Initiate", source: { name: "Studied Initiate", book: "XPHB", catalogId: studied.id }, category: "feat", choices, paragraphs: [] }],
  } });
  function render(sheet: PcSheet) {
    const catalog = createFakeCatalog({ options: [studied] });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={FEAT} /></PcCatalogAdapterContext.Provider>, { sheet });
    return { recorder, saved: () => recorder.saves.at(-1)! };
  }
  const openChoices = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    return within(await screen.findByRole("form", { name: "Edit choices for Studied Initiate" }));
  };
  const sentKeys = (save: { acquire?: readonly { keys: readonly string[] }[] }) => save.acquire?.flatMap(request => request.keys) ?? [];

  test("a replaced pick is acquired in the same save and the unrelated answer is kept; a pick of a level not reached is not offered", async () => {
    const user = userEvent.setup();
    const { saved } = render(held([answer("spells-1"), spell("spells-1-known-1", "Magic Missile", 103), motto]));
    const form = await openChoices(user);
    expect(form.getByRole("button", { name: "Spell package 1" })).toHaveAttribute("aria-pressed", "true");
    expect(form.queryByRole("group", { name: /Level 2 spell/ })).toBeNull();
    await user.click(form.getByRole("checkbox", { name: "Magic Missile" }));
    await user.click(form.getByRole("checkbox", { name: "Shield" }));
    await user.click(form.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: /Edit choices/ })).toBeNull());
    const { build, acquire } = saved();
    expect(build.features.find(entry => entry.id === FEAT)!.choices.map(choice => [choice.key, choice.selections[0].label])).toEqual([
      ["branch.spell-package", "Spell package 1"], ["spells-1-known-1", "Shield"], ["motto", "Keep going"],
    ]);
    expect(sentKeys({ acquire }).filter(key => key.includes(":spell:"))).toHaveLength(1);
    expect(acquire?.[0]).toMatchObject({ optionId: studied.id, featureId: FEAT, selections: [{ key: "spells-1-known-1" }] });
  });

  test("switching package leaves nothing of the first behind and acquires only the second's pick", async () => {
    const user = userEvent.setup();
    const { saved } = render(held([answer("spells-1"), spell("spells-1-known-1", "Magic Missile", 103), motto]));
    const form = await openChoices(user);
    await user.click(form.getByRole("button", { name: "Spell package 2" }));
    expect(form.queryByRole("checkbox", { name: "Magic Missile" })).toBeNull();
    await user.click(form.getByRole("checkbox", { name: "Misty Step" }));
    await user.click(form.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: /Edit choices/ })).toBeNull());
    const { build, acquire } = saved();
    expect(build.features.find(entry => entry.id === FEAT)!.choices.map(choice => choice.key)).toEqual(["branch.spell-package", "motto", "spells-2-known-1"]);
    expect(JSON.stringify(acquire)).not.toContain("spells-1");
    expect(acquire?.[0].selections?.map(choice => choice.key)).toEqual(["branch.spell-package", "spells-2-known-1"]);
    expect(sentKeys({ acquire }).filter(key => key.includes(":spell:"))).toHaveLength(1);
  });

  test("an unanswered package asks its question first and no pick before it", async () => {
    const user = userEvent.setup();
    render(held([]));
    const form = await openChoices(user);
    expect(form.getByRole("button", { name: "Spell package 1" })).toBeVisible();
    expect(form.queryByRole("checkbox", { name: "Shield" })).toBeNull();
    await user.click(form.getByRole("button", { name: "Spell package 2" }));
    expect(await form.findByRole("checkbox", { name: "Misty Step" })).toBeVisible();
  });

  test("Edit feature saves the same replacement with its acquisition", async () => {
    const user = userEvent.setup();
    const { saved } = render(held([answer("spells-1"), spell("spells-1-known-1", "Magic Missile", 103), motto]));
    const dialog = await open(user);
    await user.click(dialog.getByRole("button", { name: "Edit choices" }));
    await user.click(dialog.getByRole("button", { name: "Spell package 2" }));
    await user.click(await dialog.findByRole("checkbox", { name: "Misty Step" }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const { build, acquire } = saved();
    expect(build.features.find(entry => entry.id === FEAT)!.choices.map(choice => choice.key)).toEqual(["branch.spell-package", "motto", "spells-2-known-1"]);
    expect(sentKeys({ acquire }).filter(key => key.includes(":spell:"))).toHaveLength(1);
  });
});

describe("a held ability award changed to overlap its old distribution (12-R7)", () => {
  const values = ["str", "dex", "con"].map(value => ({ value, label: value.toUpperCase() }));
  const boost: PcCatalogOptionDetail = {
    id: 1900, kind: "feat", name: "Keen Body", source: "XPHB", origin: "imported", sections: [{ text: "Grow." }], references: [], metadata: {},
    choices: [{ kind: "weightedAbility", key: "boost", label: "Increase", distributions: [[2], [1, 1]], values, ceiling: 20 }],
  };
  const FEAT = "feature-keen" as PcFeatureId;
  const saved = (keys: string[]): PcFeatureChoice => ({ key: "boost", selections: keys.map(key => ({ key, label: key.toUpperCase() })) });
  const sheet = (): PcSheet => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    features: [...nerisVoss.build.features, { id: FEAT, name: "Keen Body", source: { name: "Keen Body", book: "XPHB", catalogId: boost.id, applied: ["choice.boost.dex"] }, category: "feat", choices: [saved(["dex"])], paragraphs: [] }],
  } });
  const tile = (scope: ReturnType<typeof within>, name: string) => scope.getByRole("button", { name: new RegExp(`^${name}`) });

  async function change(user: ReturnType<typeof userEvent.setup>, scope: ReturnType<typeof within>, save: string) {
    await user.click(await scope.findByRole("button", { name: "+1 / +1" }));
    await user.click(tile(scope, "DEX"));
    await user.click(tile(scope, "CON"));
    await user.click(scope.getByRole("button", { name: save }));
  }
  const expectWhole = (acquire: readonly { keys: readonly string[] }[] | undefined) => {
    expect(acquire?.flatMap(request => request.keys).sort()).toEqual(["1900:abilityIncrease:choice.boost.con", "1900:abilityIncrease:choice.boost.dex"]);
  };

  test("Edit choices confirms every key of the new award, the point that stays included", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [boost] });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={FEAT} /></PcCatalogAdapterContext.Provider>, { sheet: sheet() });
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    await change(user, within(await screen.findByRole("form", { name: "Edit choices for Keen Body" })), "Save choices");
    await waitFor(() => expect(recorder.saves.length).toBe(1));
    expectWhole(recorder.saves[0].acquire);
    expect(recorder.saves[0].build.features.find(entry => entry.id === FEAT)!.choices[0].selections.map(pick => pick.key)).toEqual(["dex", "con"]);
  });

  test("Edit feature sends the same whole award", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [boost] });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={FEAT} /></PcCatalogAdapterContext.Provider>, { sheet: sheet() });
    await user.click(await screen.findByRole("button", { name: "Edit feature" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Edit choices" }));
    await change(user, dialog, "Save changes");
    await waitFor(() => expect(recorder.saves.length).toBe(1));
    expectWhole(recorder.saves[0].acquire);
  });
});

describe("package-only features and features controlled on Play (SL-W2)", () => {
  const CLASS_ID = nerisVoss.build.classes[0].id;
  const phases = [
    { id: "full-moon", label: "Full Moon", textOnly: true as const },
    { id: "new-moon", label: "New Moon", textOnly: true as const },
    { id: "crescent-moon", label: "Crescent Moon", textOnly: true as const },
  ];
  const bareEmbodiment: PcCatalogOptionDetail = {
    id: 1910, kind: "subclassFeature", name: "Moon Phase", source: "IRONVALE", origin: "homebrew", level: 1,
    sections: [{ text: "Choose a phase." }], references: [], choices: [],
    metadata: { groups: [{ id: "lunar-phase", label: "Choose your lunar phase", alternatives: phases }] },
  };
  const empowerment: PcCatalogOptionDetail = {
    id: 1911, kind: "subclassFeature", name: "Moon Power", source: "IRONVALE", origin: "homebrew", level: 14,
    sections: [{ text: "Follows Moon Phase." }], references: [{ relation: "mention", option: bareEmbodiment }], choices: [],
    metadata: {
      groups: [{ id: "lunar-phase", label: "Choose your lunar phase", alternatives: [
        { id: "full-moon", label: "Full Moon", textOnly: true },
        { id: "new-moon", label: "New Moon", textOnly: true },
        { id: "crescent-moon", label: "Crescent Moon" },
      ] }],
      defenses: [
        { category: "resistances", value: "necrotic", branch: { groupId: "lunar-phase", alternativeId: "crescent-moon" } },
        { category: "resistances", value: "radiant", branch: { groupId: "lunar-phase", alternativeId: "crescent-moon" } },
      ],
    },
  };
  const embodiment: PcCatalogOptionDetail = { ...bareEmbodiment, references: [{ relation: "mention", option: empowerment }] };
  const EMB_ID = "feature-moon-phase" as PcFeatureId;
  const EMP_ID = "feature-moon-power" as PcFeatureId;
  const phaseChoice = (id: string, label: string): PcFeatureChoice => ({ key: "branch.lunar-phase", selections: [{ key: id, label }] });

  const lunarSheet = (phase: "full-moon" | "crescent-moon", editBuild = true): PcSheet => {
    const label = phase === "full-moon" ? "Full Moon" : "Crescent Moon";
    const sheet = reprojectSheet(nerisVoss, {
      build: {
        ...nerisVoss.build,
        classes: [{ ...nerisVoss.build.classes[0], level: 14 }],
        startingClassId: CLASS_ID,
        levels: Array.from({ length: 14 }, (_, index) => ({ level: index + 1, classId: CLASS_ID, spells: [] })),
        features: [
          { id: EMB_ID, name: embodiment.name, source: { name: embodiment.name, catalogId: embodiment.id }, category: "subclass", classId: CLASS_ID, level: 1, choices: [phaseChoice(phase, label)], paragraphs: [] },
          {
            id: EMP_ID, name: empowerment.name,
            source: {
              name: empowerment.name, catalogId: empowerment.id,
              ...(phase === "crescent-moon" ? { applied: [
                'trait.{"kind":"defense","category":"resistances","value":"necrotic","branch":{"groupId":"lunar-phase","alternativeId":"crescent-moon"}}',
                'trait.{"kind":"defense","category":"resistances","value":"radiant","branch":{"groupId":"lunar-phase","alternativeId":"crescent-moon"}}',
              ] } : {}),
            },
            category: "subclass", classId: CLASS_ID, level: 14, choices: [phaseChoice(phase, label)], paragraphs: [],
          },
        ],
        pools: [],
        spellSources: [],
        attacks: [],
      },
      entity: phase === "crescent-moon" ? { ...nerisVoss.entity, resistances: [{ damageType: "necrotic" }, { damageType: "radiant" }] } : nerisVoss.entity,
    });
    return editBuild ? sheet : { ...sheet, context: { ...sheet.context, capabilities: { ...sheet.context.capabilities, editBuild: false } } };
  };

  test("a package-only feature offers Edit choices and updates its follower both ways in one save", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [embodiment, empowerment] });
    const { recorder, unmount } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={EMB_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: lunarSheet("full-moon") },
    );
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(await screen.findByRole("form", { name: "Edit choices for Moon Phase" }));
    await user.click(form.getByRole("button", { name: "Crescent Moon" }));
    await user.click(form.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.features.find(entry => entry.id === EMB_ID)?.choices).toEqual([phaseChoice("crescent-moon", "Crescent Moon")]);
    expect(recorder.saves[0].acquire?.find(request => request.featureId === EMP_ID)).toMatchObject({
      optionId: empowerment.id,
      selections: [phaseChoice("crescent-moon", "Crescent Moon")],
      keys: expect.arrayContaining([expect.stringContaining("necrotic"), expect.stringContaining("radiant")]),
    });
    unmount();

    // Switching back from Crescent Moon to Full Moon sends the follower's branch change even with no new lines, so resistances drop.
    const second = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={EMB_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: lunarSheet("crescent-moon") },
    );
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const back = within(await screen.findByRole("form", { name: "Edit choices for Moon Phase" }));
    await user.click(back.getByRole("button", { name: "Full Moon" }));
    await user.click(back.getByRole("button", { name: "Save choices" }));
    await waitFor(() => expect(second.recorder.saves).toHaveLength(1));
    expect(second.recorder.saves[0].build.features.find(entry => entry.id === EMB_ID)?.choices).toEqual([phaseChoice("full-moon", "Full Moon")]);
    expect(second.recorder.saves[0].acquire?.find(request => request.featureId === EMP_ID)).toMatchObject({
      optionId: empowerment.id,
      keys: [],
      selections: [phaseChoice("full-moon", "Full Moon")],
    });
  });

  test("Edit feature asks the same package question, and a viewer without editBuild gets neither button", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [embodiment, empowerment] });
    const { recorder, unmount } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={EMB_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: lunarSheet("full-moon") },
    );
    const dialog = await open(user);
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    await user.click(dialog.getByRole("button", { name: "New Moon" }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.features.find(entry => entry.id === EMB_ID)?.choices).toEqual([phaseChoice("new-moon", "New Moon")]);
    expect(recorder.saves[0].acquire?.find(request => request.featureId === EMP_ID)).toMatchObject({
      optionId: empowerment.id,
      keys: [],
      selections: [phaseChoice("new-moon", "New Moon")],
    });
    unmount();

    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={EMB_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: lunarSheet("full-moon", false) },
    );
    expect(screen.queryByRole("button", { name: "Edit choices" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit feature" })).toBeNull();
  });

  test("a follower whose answer is its leader's offers no Edit choices, and offers it while the two disagree", async () => {
    const catalog = createFakeCatalog({ options: [embodiment, empowerment] });
    const show = (sheet: PcSheet) => renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={EMB_ID} /><Controls id={EMP_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const agreed = lunarSheet("crescent-moon");
    const { unmount } = show(agreed);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Edit choices" })).toHaveLength(1));
    unmount();

    show(reprojectSheet(agreed, { build: { ...agreed.build, features: agreed.build.features.map(entry =>
      entry.id === EMB_ID ? { ...entry, choices: [phaseChoice("full-moon", "Full Moon")] } : entry) } }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Edit choices" })).toHaveLength(2));
  });

  test("features with their own Play control omit Edit choices and Choices in Edit feature, while PHB Stone keeps them", async () => {
    const user = userEvent.setup();
    const stoneAlternatives = [{ id: "darkvision", label: "Darkvision", textOnly: true as const }, { id: "not-carried", label: "Not carried", textOnly: true as const }];
    const auStone: PcCatalogOptionDetail = {
      id: 1920, kind: "subclassFeature", name: "Transmuter's Stone", source: "AU", origin: "imported", level: 3,
      sections: [{ text: "Stone." }], references: [], choices: [],
      metadata: { wizardRule: "stone", groups: [{ id: "stone-benefit", label: "Stone benefit", alternatives: stoneAlternatives }] },
    };
    const phbStone: PcCatalogOptionDetail = {
      id: 1921, kind: "subclassFeature", name: "Transmuter's Stone", source: "PHB", origin: "imported", level: 6,
      sections: [{ text: "Stone." }], references: [], choices: [],
      metadata: { groups: [{ id: "stone-benefit", label: "Stone benefit", alternatives: stoneAlternatives }] },
    };
    const shielding: PcCatalogOptionDetail = {
      id: 1922, kind: "subclassFeature", name: "Aura of Elemental Shielding", source: "FRHoF", origin: "imported", level: 7,
      sections: [{ text: "Aura." }], references: [], choices: [],
      metadata: { paladin: "shielding", groups: [{ id: "elemental-shielding", label: "Element", alternatives: [{ id: "fire", label: "Fire", textOnly: true }] }] },
    };
    const catalog = createFakeCatalog({ options: [auStone, phbStone, shielding] });
    const AU_ID = "feature-au-stone" as PcFeatureId;
    const PHB_ID = "feature-phb-stone" as PcFeatureId;
    const AURA_ID = "feature-aura-shielding" as PcFeatureId;

    // AU Transmuter's Stone owned by a Wizard class: Play's Wizard panel owns it.
    const wizardSheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      classes: [{
        ...nerisVoss.build.classes[0], level: 6,
        origin: { ...nerisVoss.build.classes[0].origin, name: "Wizard", applied: ["effect.wizard=wizard"] },
        subclass: { name: "Transmuter", choices: [], applied: ["effect.wizard=transmuter"] },
      }],
      features: [
        { id: AU_ID, name: auStone.name, source: { name: auStone.name, book: "AU", catalogId: auStone.id, applied: ["effect.wizard=stone"] }, category: "subclass", classId: CLASS_ID, level: 3, choices: [], paragraphs: [] },
        { id: PHB_ID, name: phbStone.name, source: { name: phbStone.name, book: "PHB", catalogId: phbStone.id }, category: "subclass", classId: CLASS_ID, level: 6, choices: [], paragraphs: [] },
      ],
    } });
    const first = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={AU_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: wizardSheet },
    );
    await screen.findByRole("button", { name: "Edit feature" });
    expect(screen.queryByRole("button", { name: "Edit choices" })).toBeNull();
    const auDialog = await open(user);
    expect(auDialog.queryByRole("button", { name: "Edit choices" })).toBeNull();
    first.unmount();

    // PHB Transmuter's Stone has no Play control, so Edit choices is offered.
    const second = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={PHB_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: wizardSheet },
    );
    expect(await screen.findByRole("button", { name: "Edit choices" })).toBeVisible();
    second.unmount();

    // Aura of Elemental Shielding owned by a Paladin class: Play's Paladin Aura panel owns it.
    const paladinSheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      classes: [{ ...nerisVoss.build.classes[0], level: 7, origin: { ...nerisVoss.build.classes[0].origin, name: "Paladin", applied: ["effect.paladin=paladin"] }, subclass: { name: "Oath of the Noble Genies", choices: [], applied: ["effect.paladin=genies"] } }],
      features: [
        { id: AURA_ID, name: shielding.name, source: { name: shielding.name, book: "FRHoF", catalogId: shielding.id, applied: ["effect.paladin=shielding"] }, category: "subclass", classId: CLASS_ID, level: 7, choices: [], paragraphs: [] },
      ],
    } });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Controls id={AURA_ID} /></PcCatalogAdapterContext.Provider>,
      { sheet: paladinSheet },
    );
    await screen.findByRole("button", { name: "Edit feature" });
    expect(screen.queryByRole("button", { name: "Edit choices" })).toBeNull();
    const auraDialog = await open(user);
    expect(auraDialog.queryByRole("button", { name: "Edit choices" })).toBeNull();
  });
});
