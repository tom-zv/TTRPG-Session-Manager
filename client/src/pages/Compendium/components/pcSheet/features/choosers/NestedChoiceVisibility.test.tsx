import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../../catalogAdapter.js";
import { catalogOption, catalogOptions, createFakeCatalog } from "../../testSupport/catalogFixtures.js";
import { AcquireOptionForm } from "../AcquireOptionForm.js";
import { nerisVoss, reprojectSheet } from "../../testSupport/fixtures.js";
import { renderSheet } from "../../testSupport/renderSheet.js";
import { draftsFromChoices, type ChoiceDrafts } from "../ChoiceFields.js";
import { FeaturesTab } from "../FeaturesTab.js";
import { ChoiceChooser } from "./ChoiceChooser.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

// A visible feat whose two linked choices each offer one target players can see and one they cannot,
// and which grants one feat of each kind.
const IDS = { paths: 901, open: 902, sealed: 903, gift: 905, curse: 906 } as const;
const target = (id: number, name: string, hidden: boolean) => catalogOption({
  id, kind: "feat", name, source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden }, sections: [{ text: `${name} rules.` }],
});
const open = target(IDS.open, "Open Path", false);
const sealed = target(IDS.sealed, "Sealed Path", true);
const gift = target(IDS.gift, "Open Gift", false);
const curse = target(IDS.curse, "Sealed Gift", true);
const link = ({ id, kind, name, source, origin }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin });
const twinPaths = catalogOption({
  id: IDS.paths, kind: "feat", name: "Twin Paths", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false },
  sections: [{ text: "Walk one path, or two." }],
  choices: [
    { kind: "catalog", key: "path", label: "Path", count: 1, options: [link(open), link(sealed)] },
    { kind: "catalog", key: "both", label: "Both paths", count: 2, options: [link(open), link(sealed)] },
  ],
  references: [{ relation: "grant", option: link(gift) }, { relation: "grant", option: link(curse) }],
});
const catalog = () => [...catalogOptions(), twinPaths, open, sealed, gift, curse];

async function openTwinPaths(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "+ Add feature" }));
  await user.click(screen.getByRole("menuitem", { name: "Browse catalog" }));
  await waitFor(() => expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement));
  const picker = screen.getByRole("dialog", { name: "Add a feature" });
  await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "twin");
  await user.click(await within(picker).findByRole("option", { name: /Twin Paths/ }));
  return picker;
}

describe("a linked choice offers only what a character in the campaign can take", () => {
  test.each([["GM", true], ["player", false]])("a %s adding the feat is offered and granted only visible targets, with no choice it could not complete", async (_role, gm) => {
    const user = userEvent.setup();
    const fake = createFakeCatalog({ gm, options: catalog() });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={fake.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss },
    );
    const picker = await openTwinPaths(user);
    await user.click(await within(picker).findByRole("button", { name: "Choose Twin Paths" }));
    const form = await screen.findByRole("form", { name: "Add Twin Paths" });

    expect(await within(form).findByRole("button", { name: "Open Path" })).toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: "Sealed Path" })).not.toBeInTheDocument();
    // Two picks from one visible target: the player's read leaves the choice out, and so does the GM's Build.
    expect(within(form).queryByText("Both paths")).not.toBeInTheDocument();
    const adds = within(form).getByRole("region", { name: "This adds" });
    expect(within(adds).getByText(/Open Gift/)).toBeInTheDocument();
    expect(within(adds).queryByText(/Sealed Gift/)).not.toBeInTheDocument();

    await user.click(within(form).getByRole("button", { name: "Open Path" }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const added = recorder.saves[0].build.features.find(feature => feature.source.catalogId === IDS.paths);
    expect(added?.choices).toEqual([{ key: "path", selections: [expect.objectContaining({ catalogId: IDS.open })] }]);
    const granted = recorder.saves[0].build.features.flatMap(feature => feature.source.catalogId ?? []);
    expect(granted).not.toContain(IDS.curse);
  });

  test.each(["add", "edit"])("only the GM sees why a hidden target prevents a complete answer on %s", async mode => {
    const user = userEvent.setup();
    const option = { ...twinPaths, kind: "species" as const };
    const feature = { ...nerisVoss.build.features[0], name: option.name, source: { name: option.name, catalogId: option.id }, choices: [] };
    const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, features: [feature, ...nerisVoss.build.features.slice(1)] } });
    const show = (gm: boolean) => {
      const { adapter } = createFakeCatalog({ gm, options: [option, open, sealed] });
      function Form() {
        const detail = adapter.useDetail(option.id).data;
        return mode === "edit" ? <FeaturesTab layout="wide" focus={{ featureId: feature.id }} />
          : detail && <AcquireOptionForm detail={detail} onDone={() => {}} onCancel={() => {}} />;
      }
      return renderSheet(<PcCatalogAdapterContext.Provider value={adapter}><Form /></PcCatalogAdapterContext.Provider>, { sheet });
    };
    const player = show(false);
    if (mode === "edit") await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    expect(await screen.findByRole("button", { name: "Open Path" })).toBeVisible();
    expect(screen.queryByText(/Sealed Path/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Both paths" })).toBeNull();
    player.unmount();
    show(true);
    if (mode === "edit") await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const both = await screen.findByRole("list", { name: "Both paths" });
    await user.click(within(both).getByRole("button", { name: "Open Path" }));
    await user.click(screen.getByRole("button", { name: mode === "edit" ? "Save choices" : "Add to character" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Sealed Path.*hidden/i);
  });

  test("the GM's library preview still names the hidden target beside the visible one", async () => {
    const user = userEvent.setup();
    const fake = createFakeCatalog({ gm: true, options: catalog() });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={fake.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss },
    );
    const picker = await openTwinPaths(user);
    expect(await within(picker).findByText("Choose 1: Open Path, Sealed Path")).toBeInTheDocument();
    expect(within(picker).getByText("Choose 2: Open Path, Sealed Path")).toBeInTheDocument();
  });
});

/** One chooser kept the way a form keeps its draft. */
function Harness({ definition, answers }: { definition: PcCatalogChoice; answers: PcFeatureChoice[] }) {
  const [drafts, setDrafts] = useState<ChoiceDrafts>(() => draftsFromChoices([definition], answers));
  return (
    <ChoiceChooser
      definition={definition}
      draft={drafts[definition.key] ?? { picks: [] }}
      onChange={draft => setDrafts({ ...drafts, [definition.key]: draft })}
    />
  );
}

describe("editing a held answer from a GM's read", () => {
  test("a held pick of a target since hidden stays chosen, and no other hidden target is offered", async () => {
    const user = userEvent.setup();
    const hiddenToo = { ...link(target(904, "Veiled Path", true)), hidden: true as const };
    const definition: PcCatalogChoice = {
      kind: "catalog", key: "path", label: "Path", count: 1, options: [link(open), { ...link(sealed), hidden: true }, hiddenToo],
    };
    const answers = [{ key: "path", selections: [{ key: "pick-1", label: "Sealed Path", catalogId: IDS.sealed }] }];
    renderWithProviders(<Harness definition={definition} answers={answers} />, { user: testUser() });

    expect(screen.getByRole("button", { name: "Sealed Path" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Veiled Path" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Path" }));
    expect(screen.getByRole("button", { name: "Open Path" })).toHaveAttribute("aria-pressed", "true");
  });
});

// 05-R4/R5: the acquisition form offers a progression pick's live family less what its option grants outright.
describe("adding an option whose progression pick leaves out its own grant", () => {
  const discipline = (id: number, name: string, hidden = false) => catalogOption({
    id, kind: "optionalFeature", name, source: "HB", origin: "homebrew", families: ["ED"], placement: { campaignId: 1, hidden }, sections: [{ text: `${name}.` }],
  });
  const attunement = discipline(931, "Elemental Attunement");
  const fangs = discipline(932, "Fangs of the Fire Snake");
  const gong = discipline(933, "Gong of the Summit", true);
  const student = catalogOption({
    id: 930, kind: "feat", name: "Element Student", source: "HB", origin: "homebrew", placement: { campaignId: 1, hidden: false },
    sections: [{ text: "Attune, then learn one discipline." }],
    references: [{ relation: "grant", option: { ...link(attunement), families: ["ED"] } }],
    choices: [{ kind: "optionalFeature", key: "optionalfeatureProgression-1-*", label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] } }],
  });

  test.each([["GM", true], ["player", false]])("a %s is offered every visible discipline but the granted one, and saves the pick and sends both as lines", async (_role, gm) => {
    const user = userEvent.setup();
    const fake = createFakeCatalog({ gm, options: [...catalogOptions(), student, attunement, fangs, gong] });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={fake.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss },
    );
    await user.click(screen.getByRole("button", { name: "+ Add feature" }));
    await user.click(screen.getByRole("menuitem", { name: "Browse catalog" }));
    const picker = await screen.findByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "student");
    await user.click(await within(picker).findByRole("option", { name: /Element Student/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Element Student" }));
    const form = await screen.findByRole("form", { name: "Add Element Student" });
    await within(form).findByRole("checkbox", { name: /Fangs of the Fire Snake/ });
    expect(within(form).getAllByRole("checkbox", { name: /Elemental Attunement|Fangs of the Fire Snake|Gong of the Summit/ })
      .map(box => box.getAttribute("aria-label"))).toEqual(["Fangs of the Fire Snake"]);
    await user.click(within(form).getByRole("checkbox", { name: /Fangs of the Fire Snake/ }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const added = recorder.saves[0].build.features.find(feature => feature.source.catalogId === student.id);
    expect(added?.choices).toEqual([{ key: "optionalfeatureProgression-1-*", selections: [expect.objectContaining({ catalogId: fangs.id })] }]);
    // The grant and the pick, which becomes a feature of its own, go as acquire lines the server applies.
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys)).toEqual([
      `${student.id}:feature:${attunement.id}`, `${student.id}:feature:choice.optionalfeatureProgression-1-*.${fangs.id}`,
    ]);
  });
});
