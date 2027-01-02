import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogPoolRule } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureId, PcPoolId, PcInventoryRow, PcManualPoolId, PcPoolDefinition, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { PcUnarmedRule } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcPoolRuleMark } from "shared/domain/encounters/dnd5e/pcPoolRules.js";
import { detachRemovedClasses } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext, type PcBuildChange, type PcCommandOutcome } from "../adapter.js";
import { catalogDetailsFrom, PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { arcaneStudies, CATALOG_IDS, catalogOption, catalogOptions, createFakeCatalog, type FakeCatalogOptions } from "../testSupport/catalogFixtures.js";
import {
  CATALOG_FEATURE_IDS, catalogNeris, emptyCaster, heldPicksNeris, NERIS_IDS, nerisVoss, readOnlyContext, reprojectSheet,
} from "../testSupport/fixtures.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { applyLocally, deferred, renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { addFeature } from "./buildChanges.js";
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

const acquiredList = () => screen.getByRole("list", { name: /^(All )?Acquired features$/i });
const rowNames = (list = acquiredList()) => within(list).getAllByRole("button")
  .filter(button => button.getAttribute("aria-haspopup") === "dialog" && !button.matches('[aria-label^="Placement for "]'))
  .map(button => button.textContent);
const featureGroup = (name: string) => within(acquiredList()).getByRole("heading", { name }).closest("li")!;

async function openFullFeature(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(acquiredList()).getByRole("button", { name }));
  await user.click(within(screen.getByRole("dialog", { name })).getByRole("button", { name: "Open full feature" }));
}

async function chooseFeatureView(user: ReturnType<typeof userEvent.setup>, view: "By source" | "By level") {
  await user.click(screen.getByRole("button", { name: /^Feature view:/ }));
  await user.click(screen.getByRole("menuitem", { name: view }));
}

describe("Acquired reader", () => {
  test("after Undo the reader puts a retained grant at its current class level and respects a placement", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const ward = { ...build.features[1], classId: RUNE_IDS.classId, acquiredAtLevel: 4 };
    renderFeatures({}, reprojectSheet(runeguardTamsin, { build: { ...build, features: [ward] } }), { options: runeguardCatalog() });
    await chooseFeatureView(user, "By level");
    expect(rowNames(featureGroup("Level 3"))).toContain("Rune Ward");
    await user.click(screen.getByRole("button", { name: "Organize" }));
    await user.click(screen.getByRole("button", { name: "Placement for Rune Ward" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Acquired at character level" }), "1");
    await user.click(screen.getByRole("button", { name: "Save placement" }));
    expect(rowNames(featureGroup("Level 1"))).toContain("Rune Ward");
  });

  test("searching 'cunning' narrows the list to Magical Cunning", async () => {
    const user = userEvent.setup();
    renderFeatures();
    expect(rowNames().length).toBeGreaterThan(5);
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "cunning");
    expect(rowNames()).toEqual(["Magical Cunning"]);
  });

  test("the full list reveals and labels class and background references that the overview sets aside", async () => {
    const user = userEvent.setup();
    const summary = {
      id: "wizard-summary" as typeof NERIS_IDS.magicalCunning,
      name: "Wizard", source: { name: "Wizard" }, category: "class" as const,
      choices: [], paragraphs: ["Starting equipment."],
    };
    const active = {
      ...summary, id: "warlock-action" as typeof NERIS_IDS.magicalCunning,
      name: "Warlock", source: { name: "Warlock" }, timing: "reaction" as const,
    };
    const background: PcFeature = {
      ...summary, id: "sage-background" as PcFeature["id"], category: "background",
      name: "Sage", source: { name: "Sage" }, paragraphs: ["Choose an origin feat."],
    };
    const build = { ...nerisVoss.build, features: [...nerisVoss.build.features, summary, active, background] };
    renderFeatures({}, reprojectSheet(nerisVoss, { build }));
    expect(rowNames()).not.toContain("Wizard");
    expect(rowNames()).not.toContain("Sage");
    expect(rowNames()).toEqual(expect.arrayContaining(["Warlock", "Magical Cunning", "Fey Ancestry", "Skill Expert"]));
    const hidden = screen.getByRole("button", { name: "Hidden features (2)" });
    await user.click(hidden);
    expect(hidden).toHaveAttribute("aria-expanded", "true");
    expect(rowNames()).toEqual(expect.arrayContaining(["Wizard", "Sage", "Warlock"]));
    expect(screen.queryByRole("button", { name: "Move Sage" })).not.toBeInTheDocument();
    const organize = screen.getByRole("button", { name: "Organize" });
    await user.click(organize);
    expect(organize).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Hide Warlock" })).not.toBeInTheDocument();
    const placement = screen.getByRole("button", { name: "Placement for Sage" });
    await user.click(placement);
    const popup = screen.getByRole("dialog", { name: "Placement for Sage" });
    expect(within(popup).getByRole("combobox", { name: "Acquired at character level" })).toHaveDisplayValue("Known acquisition level (1)");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(placement).toHaveFocus());
    const move = screen.getByRole("button", { name: "Move Sage" });
    move.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Drop in overview" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "Hidden features (1)" }));
    expect(rowNames(featureGroup("Background"))).toEqual(["Sage"]);
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "starting equipment");
    expect(rowNames()).toEqual(["Warlock", "Wizard"]);
  });

  test("one menu controls grouping and remembers the source sort when switching views", async () => {
    const user = userEvent.setup();
    const levels: Record<string, number> = { "Arcane Recovery": 5, "Eldritch Invocations": 2, "Potent Cantrip": 2 };
    const build = { ...nerisVoss.build, features: nerisVoss.build.features.map(feature => ({
      ...feature, acquiredAtLevel: levels[feature.name],
    })) };
    renderFeatures({}, reprojectSheet(nerisVoss, { build }));
    const sourceAlphabetical = ["Arcane Recovery", "Eldritch Invocations", "Magical Cunning", "Potent Cantrip"];
    const byAcquisitionLevel = ["Eldritch Invocations", "Potent Cantrip", "Arcane Recovery", "Magical Cunning"];
    expect(rowNames(featureGroup("Class & subclass"))).toEqual(sourceAlphabetical);
    expect(within(featureGroup("Class & subclass")).getByText(/Level 5/)).toBeVisible();

    const trigger = screen.getByRole("button", { name: "Feature view: By source" });
    await user.click(trigger);
    expect(within(screen.getByRole("menu")).getByText("Group by")).toBeVisible();
    expect(within(screen.getByRole("menu")).getByText("Sort by")).toBeVisible();
    await user.click(screen.getByRole("menuitem", { name: "Level" }));
    expect(rowNames(featureGroup("Class & subclass"))).toEqual(byAcquisitionLevel);

    await user.click(trigger);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByRole("button", { name: "Feature view: By level" })).toHaveFocus();
    const levelTwo = featureGroup("Level 2");
    expect(rowNames(levelTwo)).toEqual(["Eldritch Invocations", "Potent Cantrip"]);
    expect(within(levelTwo).getAllByText(/Level 2/)).toHaveLength(1);
    const general = featureGroup("General features");
    expect(within(general).queryByText(/Level 2/)).not.toBeInTheDocument();
    expect(rowNames(featureGroup("General features"))).toContain("Magical Cunning");
    await user.click(trigger);
    expect(screen.getAllByRole("menuitem").map(item => item.textContent)).toEqual(["By source", "By level"]);
    await user.click(screen.getByRole("menuitem", { name: "By source" }));
    expect(rowNames(featureGroup("Class & subclass"))).toEqual(byAcquisitionLevel);

    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "A–Z" }));
    expect(rowNames(featureGroup("Class & subclass"))).toEqual(sourceAlphabetical);
  });

  test("a multiclass ability stays in General features until assigned a character level", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await chooseFeatureView(user, "By level");
    expect(rowNames(featureGroup("General features"))).toContain("Magical Cunning");
    await user.click(screen.getByRole("button", { name: "Organize" }));
    const placement = screen.getByRole("button", { name: "Placement for Magical Cunning" });
    await user.click(placement);
    const popup = screen.getByRole("dialog", { name: "Placement for Magical Cunning" });
    expect(acquiredList()).not.toContainElement(popup);
    const level = within(popup).getByRole("combobox", { name: "Acquired at character level" });
    expect(level).toHaveDisplayValue("No known acquisition level");
    expect(level).toHaveFocus();
    const search = screen.getByRole("searchbox", { name: "Search features" });
    await user.click(search);
    expect(popup).not.toBeInTheDocument();
    expect(search).toHaveFocus();
    await user.click(placement);
    await user.keyboard("{Escape}");
    expect(placement).toHaveFocus();
    await user.click(placement);
    await user.selectOptions(screen.getByRole("combobox", { name: "Acquired at character level" }), "5");
    await user.click(screen.getByRole("button", { name: "Save placement" }));
    expect(rowNames(featureGroup("Level 5"))).toEqual(["Magical Cunning"]);
    const saved = recorder.saves[0].build.features.find(feature => feature.id === NERIS_IDS.magicalCunning);
    expect(saved).toMatchObject({ acquiredAtLevel: 5, level: 2 });

    expect(screen.queryByRole("button", { name: "Level 5" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "magical cunning");
    expect(rowNames(featureGroup("Level 5"))).toEqual(["Magical Cunning"]);
  });

  test("dragging an ability into hidden features and back to a level preserves the ability and its uses", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await chooseFeatureView(user, "By level");
    await user.click(screen.getByRole("button", { name: "Organize" }));
    const transfer = new Map<string, string>();
    const dataTransfer = { items: [], setData: (type: string, value: string) => transfer.set(type, value), getData: (type: string) => transfer.get(type) };
    const dragAbility = () => fireEvent.dragStart(within(acquiredList()).getByRole("button", { name: "Magical Cunning" }).closest("li")!, { dataTransfer });
    dragAbility();
    fireEvent.drop(screen.getByRole("button", { name: /Hidden features/ }).closest("li")!, { dataTransfer });
    await waitFor(() => expect(rowNames()).not.toContain("Magical Cunning"));
    await user.click(screen.getByRole("button", { name: /Hidden features/ }));
    dragAbility();
    fireEvent.drop(screen.getByText("3", { selector: "li" }), { dataTransfer });
    await waitFor(() => expect(rowNames(featureGroup("Level 3"))).toContain("Magical Cunning"));
    expect(recorder.saves.at(-1)?.build.features.find(row => row.id === NERIS_IDS.magicalCunning)).toMatchObject({
      acquiredAtLevel: 3, poolIds: [NERIS_IDS.magicalCunningPool],
    });
  });

  test("each feature family mixes official options and homebrew alphabetically and both starter feats appear at level one", async () => {
    const user = userEvent.setup();
    const feature = (name: string, category: PcFeature["category"], catalogId: number): PcFeature => ({
      id: name as PcFeature["id"], name, source: { name, catalogId }, category, choices: [], paragraphs: [name],
    });
    const human = feature("Human", "species", 71);
    human.choices = [{ key: "origin", selections: [{ key: "pick-1", label: "Tough", catalogId: 73 }] }];
    const background = feature("Acolyte", "background", 72);
    const metamagic = feature("Metamagic Adept", "feat", 78);
    metamagic.choices = [{ key: "options", selections: [{ key: "pick-1", label: "Subtle Spell", catalogId: 77 }] }];
    const build = { ...nerisVoss.build, species: { ...human.source, catalogId: 71, choices: [] }, background: { ...background.source, catalogId: 72, choices: [] }, features: [
      human, background, metamagic, feature("Magic Initiate", "feat", 74), feature("Witch Sight", "class", 75), feature("Ashen Eyes", "other", 76),
    ] };
    renderFeatures({}, { ...reprojectSheet(nerisVoss, { build }), featureCatalog: {
      71: { kind: "species", origin: "imported", revision: 1 }, 72: { kind: "background", origin: "imported", revision: 1, grantedFeatIds: [74] },
      73: { kind: "feat", origin: "imported", revision: 1, originFeat: true }, 74: { kind: "feat", origin: "imported", revision: 1, originFeat: true },
      75: { kind: "optionalFeature", origin: "imported", revision: 1, family: "invocation" },
      76: { kind: "optionalFeature", origin: "homebrew", revision: 1, family: "invocation" },
      77: { kind: "optionalFeature", origin: "imported", revision: 1, family: "metamagic" }, 78: { kind: "feat", origin: "imported", revision: 1 },
    } });
    expect(rowNames(featureGroup("Eldritch Invocations"))).toEqual(["Ashen Eyes", "Witch Sight"]);
    expect(rowNames(featureGroup("Metamagic"))).toEqual(["Subtle Spell"]);
    await chooseFeatureView(user, "By level");
    expect(rowNames(featureGroup("Level 1"))).toEqual(expect.arrayContaining(["Tough", "Magic Initiate"]));
  });

  test("the Combat maneuvers group combines catalog picks, dice-linked features and explicitly marked homebrew", async () => {
    const user = userEvent.setup();
    const maneuverId = 4000;
    const poolId = NERIS_IDS.magicalCunningPool;
    const sourceFeature: PcFeature = {
      id: "superiority" as PcFeature["id"], name: "Combat Superiority", source: { name: "Battle Master" },
      category: "subclass", level: 3, paragraphs: ["You learn maneuvers."], poolIds: [poolId],
      choices: [{ key: "maneuvers", selections: [{ key: "pick-1", label: "Trip Attack", catalogId: maneuverId, paragraphs: ["The target makes a Strength save."] }] }],
    };
    const homebrew: PcFeature = {
      id: "omen" as PcFeature["id"], name: "Omen", source: { name: "Custom" },
      category: "other", combatManeuver: true, choices: [], paragraphs: ["Impose a penalty on a save."],
    };
    const build = {
      ...nerisVoss.build,
      features: [...nerisVoss.build.features, sourceFeature, homebrew],
      pools: nerisVoss.build.pools.map(pool => pool.id === poolId ? { ...pool, label: "Superiority Dice (d8)" } : pool),
    };
    renderFeatures({}, { ...reprojectSheet(nerisVoss, { build }), featureCatalog: { [maneuverId]: { origin: "imported", kind: "optionalFeature", revision: 1, family: "maneuver" } } });

    expect(rowNames(featureGroup("Combat maneuvers"))).toEqual(["Magical Cunning", "Omen", "Trip Attack"]);
    expect(rowNames(featureGroup("Class & subclass"))).toContain("Combat Superiority");
    await openFullFeature(user, "Trip Attack");
    expect(screen.getByRole("article", { name: "Trip Attack" })).toHaveTextContent("The target makes a Strength save.");
    await user.click(screen.getByRole("button", { name: "Open source feature" }));
    expect(screen.getByRole("article", { name: "Combat Superiority" })).toHaveTextContent("Trip Attack");
  });

  test("opening a search result in full and going Back preserves the search", async () => {
    const user = userEvent.setup();
    renderFeatures();
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "cunning");
    await openFullFeature(user, "Magical Cunning");
    expect(screen.getByRole("article", { name: "Magical Cunning" })).toHaveTextContent("1-minute rite");
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(screen.getByRole("searchbox", { name: "Search features" })).toHaveValue("cunning");
    expect(rowNames()).toEqual(["Magical Cunning"]);
  });

  test("a deep link shows the whole feature even when the current search would hide it", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    function Harness() {
      const [focus, setFocus] = useState<FeaturesTabProps["focus"]>(undefined);
      return (
        <PcCatalogAdapterContext.Provider value={catalog.adapter}>
          <button type="button" onClick={() => setFocus({ featureId: NERIS_IDS.magicInitiate })}>Open Magic Initiate</button>
          <FeaturesTab layout="wide" focus={focus} onFocusChange={setFocus} />
        </PcCatalogAdapterContext.Provider>
      );
    }
    renderSheet(<Harness />, { sheet: nerisVoss });
    await user.type(screen.getByRole("searchbox", { name: "Search features" }), "ancestry");
    expect(rowNames()).toEqual(["Fey Ancestry"]);

    await user.click(screen.getByRole("button", { name: "Open Magic Initiate" }));
    const detail = screen.getByRole("article", { name: "Magic Initiate (Wizard)" });
    expect(screen.queryByRole("button", { name: "+ Add feature" })).not.toBeInTheDocument();
    expect(detail).toHaveTextContent("You learn two Wizard cantrips and one level 1 Wizard spell");
    expect(within(detail).getByText("Find Familiar")).toBeInTheDocument();
  });

  test("at compact width a tap pins the rules and Back from full view returns focus to the row", async () => {
    const user = userEvent.setup();
    const onFocusChange = vi.fn();
    renderFeatures({ layout: "compact", onFocusChange });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(within(acquiredList()).getByRole("button", { name: "Fey Ancestry" }));
    expect(onFocusChange).not.toHaveBeenCalled();
    const peek = screen.getByRole("dialog", { name: "Fey Ancestry" });
    expect(peek).toHaveTextContent("Advantage on saving throws");
    expect(within(peek).getByRole("button", { name: "Close feature preview" })).toBeInTheDocument();
    expect(acquiredList()).toBeInTheDocument();

    await user.click(within(peek).getByRole("button", { name: "Open full feature" }));
    expect(screen.getByRole("article", { name: "Fey Ancestry" })).toHaveTextContent("Advantage on saving throws");
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(within(acquiredList()).getByRole("button", { name: "Fey Ancestry" })).toHaveFocus();
  });

  test("a feature whose catalog link was redacted says the entry is hidden and still shows the kept text", async () => {
    const user = userEvent.setup();
    renderFeatures({}, catalogNeris);
    await openFullFeature(user, "Shadow Pact");
    const detail = screen.getByRole("article", { name: "Shadow Pact" });
    expect(detail).toHaveTextContent("Catalog entry hidden");
    expect(detail).toHaveTextContent("step into dim light and reappear");

    await user.click(screen.getByRole("button", { name: "Back to features" }));
    await user.click(screen.getByRole("button", { name: /Hidden features/ }));
    await openFullFeature(user, "Acolyte");
    expect(screen.getByRole("article", { name: "Acolyte" })).not.toHaveTextContent("Catalog entry hidden");
  });

  test("name and timing can be saved together without changing other features or uses", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } });
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(screen.getByRole("dialog", { name: "Edit feature · Magical Cunning" })).toContainElement(input);
    await waitFor(() => expect(input).toHaveFocus());
    await user.clear(input);
    await user.type(input, "Pact Rite");
    await user.selectOptions(screen.getByRole("combobox", { name: "Action timing" }), "reaction");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(recorder.saves).toHaveLength(1);
    const [save] = recorder.saves;
    expect(save.expectedRevision).toBe(nerisVoss.revisions.build);
    const renamed = save.build.features.find(feature => feature.id === NERIS_IDS.magicalCunning);
    expect(renamed).toMatchObject({ name: "Pact Rite", timing: "reaction" });
    expect(renamed?.poolIds).toEqual([NERIS_IDS.magicalCunningPool]);
    const others = (build: PcBuild) => build.features.filter(feature => feature.id !== NERIS_IDS.magicalCunning);
    expect(others(save.build)).toEqual(others(nerisVoss.build));
    expect(save.build.pools).toEqual(nerisVoss.build.pools);
    expect(await screen.findByRole("article", { name: "Pact Rite" })).toBeInTheDocument();
  });

  test("closing the feature editor with Escape returns focus to Edit feature", async () => {
    const user = userEvent.setup();
    renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } });
    expect(screen.queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Edit feature" });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  test("Action timing sets, updates and clears timing on an existing feature while keeping actionLabel", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } });
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    const select = screen.getByRole("combobox", { name: "Action timing" });
    expect(screen.getByRole("dialog", { name: "Edit feature · Magical Cunning" })).toContainElement(select);
    expect(select).toHaveValue("other");
    await user.selectOptions(select, "action");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(recorder.saves).toHaveLength(1);
    const updated = recorder.saves[0].build.features.find(feature => feature.id === NERIS_IDS.magicalCunning)!;
    expect(updated.timing).toBe("action");
    expect(updated.actionLabel).toBe("1-minute rite");

    // Clearing removes the timing key while still keeping actionLabel.
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Action timing" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(recorder.saves).toHaveLength(2);
    const cleared = recorder.saves[1].build.features.find(feature => feature.id === NERIS_IDS.magicalCunning)!;
    expect("timing" in cleared).toBe(false);
    expect(cleared.actionLabel).toBe("1-minute rite");
  });

  test("Action timing is available on a catalog feature without a timing and saves the chosen value", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { featureId: CATALOG_FEATURE_IDS.acolyte } }, catalogNeris);
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    const select = screen.getByRole("combobox", { name: "Action timing" });
    expect(select).toHaveValue("");
    await user.selectOptions(select, "bonus action");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.find(feature => feature.id === CATALOG_FEATURE_IDS.acolyte)?.timing).toBe("bonus action");
  });

  test("Remove asks first and sends one build change that drops only that feature", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } });
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    await user.click(screen.getByRole("button", { name: "Remove feature" }));
    expect(recorder.saves).toHaveLength(0);
    const confirm = screen.getByRole("group", { name: "Remove Magical Cunning" });
    await user.click(within(confirm).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("group", { name: "Remove Magical Cunning" })).not.toBeInTheDocument();
    const remove = screen.getByRole("button", { name: "Remove feature" });
    expect(remove).toHaveFocus();

    await user.click(remove);
    await user.click(within(screen.getByRole("group", { name: "Remove Magical Cunning" })).getByRole("button", { name: "Remove Magical Cunning" }));
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.map(feature => feature.id)).toEqual(nerisVoss.build.features.map(feature => feature.id).filter(id => id !== NERIS_IDS.magicalCunning));
    expect(acquiredList()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit feature" })).not.toBeInTheDocument();
  });

  test("canceling a feature edit and going back leaves other feature previews available", async () => {
    const user = userEvent.setup();
    renderFeatures();
    await openFullFeature(user, "Magical Cunning");
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Magical Cunning");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    await openFullFeature(user, "Fey Ancestry");
    expect(screen.getByRole("article", { name: "Fey Ancestry" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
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
    await openAddMenu(user, "Add custom feature");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ember Tattoo");
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    expect(await screen.findByRole("article", { name: "Ember Tattoo" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to features" }));
    await openFullFeature(user, "Fey Ancestry");
    expect(screen.getByRole("article", { name: "Fey Ancestry" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(acquiredList()).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  test("a read-only viewer can read features with no editing controls", async () => {
    const user = userEvent.setup();
    renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } }, reprojectSheet(nerisVoss, { context: readOnlyContext() }));
    expect(screen.queryByRole("button", { name: "Edit feature" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add feature" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Configure uses" })).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Magical Cunning" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to features" }));
    expect(screen.queryByRole("button", { name: "Organize" })).not.toBeInTheDocument();
  });

  test("Training & proficiencies is available from the acquired reader", async () => {
    const user = userEvent.setup();
    renderFeatures({ layout: "compact" });
    await user.click(screen.getByRole("button", { name: "Training & proficiencies" }));
    const training = screen.getByRole("region", { name: "Training & proficiencies" });
    expect(training).toHaveTextContent("Calligrapher's Supplies");
  });
});

describe("Choice editing controls", () => {
  test("a catalog feature with no choices omits the edit control and configures new uses in the feature editor", async () => {
    const user = userEvent.setup();
    renderFeatures({ focus: { featureId: CATALOG_FEATURE_IDS.acolyte } }, catalogNeris, {
      options: catalogOptions().map(option => option.id === CATALOG_IDS.acolyte ? { ...option, choices: [] } : option),
    });
    const article = screen.getByRole("article", { name: "Acolyte" });
    expect(screen.queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
    expect(within(article).queryByRole("button", { name: /limited uses|configure uses/i })).not.toBeInTheDocument();
    await user.click(within(article).getByRole("button", { name: "Edit feature" }));
    const editor = screen.getByRole("dialog", { name: "Edit feature · Acolyte" });
    expect(within(editor).getByRole("checkbox", { name: "Track uses" })).toBeVisible();
    expect(within(editor).queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
  });
});

describe("Editing held choices", () => {
  const held = heldPicksNeris.build.features.find(feature => feature.id === CATALOG_FEATURE_IDS.arcaneStudies)!;
  const answer = (key: string) => held.choices.find(choice => choice.key === key);

  test("server-keyed picks read as checked and go back exactly as stored, beside new picks and dropped definitions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures(
      { focus: { featureId: CATALOG_FEATURE_IDS.arcaneStudies } }, heldPicksNeris, { options: [...catalogOptions(), arcaneStudies] },
    );
    await user.click(screen.getByRole("button", { name: "Edit choices" }));
    const form = screen.getByRole("form", { name: "Edit choices for Arcane Studies" });

    const traditions = within(form).getByRole("list", { name: "Traditions" });
    expect(within(traditions).getAllByRole("button")).toHaveLength(3);
    expect(within(traditions).getByRole("button", { name: "Magic Initiate (Cleric)" })).toHaveAttribute("aria-pressed", "true");
    const spells = within(form).getByRole("group", { name: "Studied spells" });
    expect(within(spells).getByRole("checkbox", { name: "Fire Bolt" })).toBeChecked();
    expect(within(spells).getByRole("checkbox", { name: "Eldritch Blast" })).toBeChecked();
    // Two of two held: the rest are full, and no held target is listed twice.
    expect(within(spells).getByRole("checkbox", { name: "Magic Missile" })).toBeDisabled();
    expect(within(spells).getAllByRole("checkbox", { name: "Fire Bolt" })).toHaveLength(1);

    // Narrowing the search keeps the held pick that no longer matches, unduplicated.
    await user.type(within(spells).getByRole("searchbox", { name: "Filter spells by name" }), "fire");
    expect(within(spells).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(spells).getByRole("checkbox", { name: "Eldritch Blast" })).toBeChecked();
    expect(within(spells).queryByRole("checkbox", { name: "Magic Missile" })).not.toBeInTheDocument();

    await user.click(within(traditions).getByRole("button", { name: "Magic Initiate (Wizard)" }));
    await user.click(within(form).getByRole("button", { name: "Save choices" }));

    expect(recorder.saves).toHaveLength(1);
    const saved = recorder.saves[0].build.features.find(feature => feature.id === CATALOG_FEATURE_IDS.arcaneStudies)!;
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
  test("the chosen pool changes only its capacity, keeping partial recovery and the feature that shares it", async () => {
    const user = userEvent.setup();
    const wardPool = "pool-ward" as PcManualPoolId;
    const ward: PcPoolDefinition = {
      id: wardPool, label: "Ward charges", capacity: 3, source: { name: "Warlock" },
      recovery: [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }],
    };
    const sheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      features: nerisVoss.build.features.map(feature => (feature.id === NERIS_IDS.magicalCunning
        ? { ...feature, poolIds: [NERIS_IDS.magicalCunningPool, wardPool] }
        : feature.name === "Fey Ancestry" ? { ...feature, poolIds: [wardPool] } : feature)),
      pools: [...nerisVoss.build.pools, ward],
    } });
    const { recorder } = renderFeatures({ focus: { featureId: NERIS_IDS.magicalCunning } }, sheet);
    await user.click(screen.getByRole("button", { name: "Configure uses" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Which uses" }), "Ward charges");
    const form = screen.getByRole("form", { name: "Configure uses for Magical Cunning" });
    expect(form).toHaveTextContent("Recovers: 1 on short rest · All on long rest");
    expect(form).toHaveTextContent(/Shared with Fey Ancestry.*stays theirs if you stop tracking/i);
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

describe("Configure uses of a counter that follows an answered ability", () => {
  test.each([["int", "3 · INT modifier"], [undefined, "Follows an ability not chosen yet"]])("answered %s it reads %s", async (ability, text) => {
    const user = userEvent.setup();
    const pool = "pool-veil" as PcManualPoolId;
    const source = { name: "Veil", applied: [pcPoolRuleMark({ resourceKey: "veil", uses: { abilityOf: "ability-1" } })] };
    const feature: PcFeature = { id: "veil" as PcFeatureId, name: "Veil", category: "feat", source, paragraphs: ["Vanish."], poolIds: [pool],
      choices: ability ? [{ key: "ability-1", selections: [{ key: ability, label: ability }] }] : [] };
    renderFeatures({ focus: { featureId: feature.id } }, reprojectSheet(emptyCaster, {
      entity: { ...emptyCaster.entity, abilityScores: { ...emptyCaster.entity.abilityScores, int: 16 } },
      build: { ...emptyCaster.build, features: [feature], pools: [{ id: pool, label: "Veil", capacity: 0, source, resourceKey: "veil",
        scaling: { kind: "formula", by: "proficiency", factor: 0 }, recovery: [{ on: "long", kind: "all" }] }] },
    }));
    await user.click(screen.getByRole("button", { name: "Configure uses" }));
    expect(within(screen.getByRole("form", { name: "Configure uses for Veil" })).getByText(text)).toBeVisible();
  });
});

describe("Configure uses after a refresh", () => {
  test("a capacity-only edit keeps a recovery rule another save changed while the form was open", async () => {
    const user = userEvent.setup();
    const wardPool = "pool-ward" as PcManualPoolId;
    const ward: PcPoolDefinition = { id: wardPool, label: "Ward charges", capacity: 3, source: { name: "Warlock" }, recovery: [{ on: "short", kind: "all" }] };
    const sheet = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      features: nerisVoss.build.features.map(feature => (feature.id === NERIS_IDS.magicalCunning ? { ...feature, poolIds: [NERIS_IDS.magicalCunningPool, wardPool] } : feature)),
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
        <FeaturesTab layout="wide" focus={{ featureId: NERIS_IDS.magicalCunning }} />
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

test("a timing changed elsewhere is named before a second save replaces it, and one that was not chosen is kept", async () => {
  const user = userEvent.setup();
  const timed = (timing?: "reaction" | "bonus action", revision = 0) => reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, features: nerisVoss.build.features.map(feature => feature.id === NERIS_IDS.arcaneRecovery ? { ...feature, timing } : feature) },
    revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + revision },
  });
  const elsewhere = timed("bonus action", 1);
  let refused = 0;
  const { recorder } = renderSheet(<FeaturesTab layout="wide" focus={{ featureId: NERIS_IDS.arcaneRecovery }} />, {
    sheet: timed("reaction"),
    saveBuild: (change, current) => refused++ === 0 ? { kind: "conflict", sheet: elsewhere, reason: "The character has changed." } : saveLocally(current, change),
  });
  await user.click(screen.getByRole("button", { name: "Edit feature" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByText(/timing is now/)).toBeNull();
  await user.selectOptions(dialog.getByRole("combobox", { name: "Action timing" }), "None");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  expect(await dialog.findByText(/timing is now Bonus Action\. Saving replaces it/)).toBeInTheDocument();
  expect(recorder.saves).toHaveLength(1);
  // Taking the choice back leaves the other one alone.
  await user.selectOptions(dialog.getByRole("combobox", { name: "Action timing" }), "Bonus Action");
  expect(dialog.getByText(/timing is now Bonus Action\. It stays that way/)).toBeInTheDocument();
  await user.type(dialog.getByRole("textbox", { name: "Action note" }), "short");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[1].expectedRevision).toBe(elsewhere.revisions.build);
  expect(recorder.saves[1].build.features.find(feature => feature.id === NERIS_IDS.arcaneRecovery)).toMatchObject({ timing: "bonus action", actionLabel: "short" });
});

test("the timing the form opened with can be put back over a newer one, and a conflict that left the timing alone says so", async () => {
  const user = userEvent.setup();
  const timed = (timing: "reaction" | "bonus action", revision = 0) => reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, features: nerisVoss.build.features.map(feature => feature.id === NERIS_IDS.arcaneRecovery ? { ...feature, timing } : feature) },
    revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + revision },
  });
  const answers = [timed("reaction", 1), timed("bonus action", 2)];
  const { recorder } = renderSheet(<FeaturesTab layout="wide" focus={{ featureId: NERIS_IDS.arcaneRecovery }} />, {
    sheet: timed("reaction"),
    saveBuild: (change, current) => {
      const sheet = answers.shift();
      return sheet ? { kind: "conflict", sheet, reason: "The character has changed." } : saveLocally(current, change);
    },
  });
  await user.click(screen.getByRole("button", { name: "Edit feature" }));
  const dialog = within(screen.getByRole("dialog"));
  const list = dialog.getByRole("combobox", { name: "Action timing" });
  const save = dialog.getByRole("button", { name: "Save changes" });
  await user.selectOptions(list, "None");
  await user.click(save);
  expect(await dialog.findByText(/timing is now Reaction\. Saving replaces it/)).toBeInTheDocument();
  await user.click(save);
  expect(await dialog.findByText(/timing is now Bonus Action\. Saving replaces it/)).toBeInTheDocument();
  await user.selectOptions(list, "Reaction");
  expect(dialog.getByText(/timing is now Bonus Action\. Saving replaces it/)).toBeInTheDocument();
  await user.click(save);
  await waitFor(() => expect(recorder.saves).toHaveLength(3));
  expect(recorder.saves[2].build.features.find(feature => feature.id === NERIS_IDS.arcaneRecovery)).toMatchObject({ timing: "reaction" });
});

test("a timing nobody touched follows the character, and choosing the old one is a choice", async () => {
  const user = userEvent.setup();
  const timed = (timing: "reaction" | "bonus action", revision = 0) => reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, features: nerisVoss.build.features.map(feature => feature.id === NERIS_IDS.arcaneRecovery ? { ...feature, timing } : feature) },
    revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + revision },
  });
  let refused = 0;
  const { recorder } = renderSheet(<FeaturesTab layout="wide" focus={{ featureId: NERIS_IDS.arcaneRecovery }} />, {
    sheet: timed("reaction"),
    saveBuild: (change, current) => refused++ === 0 ? { kind: "conflict", sheet: timed("bonus action", 1), reason: "The character has changed." } : saveLocally(current, change),
  });
  await user.click(screen.getByRole("button", { name: "Edit feature" }));
  const dialog = within(screen.getByRole("dialog"));
  const list = dialog.getByRole("combobox", { name: "Action timing" });
  // Chosen and taken back is not chosen.
  await user.selectOptions(list, "None");
  await user.selectOptions(list, "Reaction");
  await user.type(dialog.getByRole("textbox", { name: "Action note" }), "short");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(list).toHaveDisplayValue("Bonus Action"));
  expect(dialog.getByText(/timing is now Bonus Action\. It stays that way/)).toBeInTheDocument();
  await user.selectOptions(list, "Reaction");
  await user.selectOptions(list, "Bonus Action");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[1].build.features.find(feature => feature.id === NERIS_IDS.arcaneRecovery)).toMatchObject({ timing: "bonus action", actionLabel: "short" });
});

/** Opens the `+ Add feature` menu and chooses one of its entries. */
async function openAddMenu(user: ReturnType<typeof userEvent.setup>, entry: "Browse catalog" | "Add custom feature") {
  await user.click(screen.getByRole("button", { name: "+ Add feature" }));
  await user.click(screen.getByRole("menuitem", { name: entry }));
  // The dialog moves focus into itself on the next frame; typing before that would race it.
  await waitFor(() => expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement));
}

describe("Adding a feature", () => {
  test("direct add uses current levels, keeps the searched tag through confirmation and stores an ordinary feature", async () => {
    const user = userEvent.setup();
    const boon = catalogOption({ id: 962, kind: "feat", name: "Boon of Speed", source: "XPHB", origin: "imported",
      prerequisiteText: "Character level 19+", sections: [{ text: "Gain speed." }] });
    const { adapter } = createFakeCatalog({ options: [boon] });
    adapter.useEligible = ({ classes, choice, q, ids, includeUnmet }) => {
      const current = classes[0]?.level === nerisVoss.build.classes[0].level && !choice;
      const rows = current && includeUnmet && (q === "speed" || ids?.includes(boon.id)) ? [boon] : [];
      return { status: "ready", retry: () => {}, data: {
        rows, limit: 25, offset: 0, total: rows.length, unmetHidden: !includeUnmet, unmetIds: rows.map(row => row.id),
      } };
    };
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>, { sheet: nerisVoss },
    );
    await openAddMenu(user, "Browse catalog");
    expect(screen.getByText(/Some options need prerequisites/)).toBeVisible();
    expect(screen.queryByRole("option", { name: /Boon of Speed/ })).not.toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "Search options" }), "speed");
    await user.click(await screen.findByRole("option", { name: /Boon of Speed.*Prerequisite not met/ }));
    expect(screen.getByRole("region", { name: "Option preview" })).toHaveTextContent("Prerequisite not met");
    await user.click(screen.getByRole("button", { name: "Choose Boon of Speed" }));
    expect(await screen.findByRole("form", { name: "Add Boon of Speed" })).toHaveTextContent("Prerequisite not met");
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    expect(recorder.saves[0].build.features.at(-1)?.source.catalogId).toBe(boon.id);
    expect(screen.queryByText(/Prerequisite not met/)).not.toBeInTheDocument();
  });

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
    await openAddMenu(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "cinder");
    await user.click(await within(picker).findByRole("option", { name: /Cinder Ward/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Cinder Ward" }));

    const form = await screen.findByRole("form", { name: "Add Cinder Ward" });
    expect(screen.queryByRole("dialog", { name: "Add a feature" })).not.toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
    expect(within(form).getByRole("combobox", { name: "Action timing" })).toHaveValue("reaction");
    await user.click(within(form).getByRole("button", { name: "Ember shell" }));
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(recorder.saves).toHaveLength(1);
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(nerisVoss.revisions.build);
    expect(build.features.find(feature => feature.source.catalogId === CATALOG_IDS.cinderWard)).toMatchObject({
      name: "Cinder Ward", category: "feat", timing: "reaction",
      choices: [{ key: "effect", selections: [{ key: "ember", label: "Ember shell" }] }],
    });
    expect(build.features).toHaveLength(nerisVoss.build.features.length + 1);
    const classLevels = nerisVoss.build.classes.reduce((sum, entry) => sum + entry.level, 0);
    expect(build.features.find(feature => feature.name === "Cinder Ward")?.acquiredAtLevel).toBe(classLevels);
    expect(await screen.findByRole("article", { name: "Cinder Ward" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("Browse catalog lets the player clear a suggested timing to None so no timing key is saved", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await openAddMenu(user, "Browse catalog");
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
    const added = recorder.saves[0].build.features.find(feature => feature.source.catalogId === CATALOG_IDS.cinderWard)!;
    expect("timing" in added).toBe(false);
  });

  test("an option hidden since it was picked says so, keeps the form and sends nothing more", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: nerisVoss, saveBuild: () => ({ kind: "invalid", issues: [{ path: "build.features.8.source.catalogId", message: "The option is unavailable." }] }) },
    );
    await openAddMenu(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "cinder");
    await user.click(await within(picker).findByRole("option", { name: /Cinder Ward/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Cinder Ward" }));
    const form = await screen.findByRole("form", { name: "Add Cinder Ward" });
    await user.click(within(form).getByRole("button", { name: "Add to character" }));

    expect(await within(form).findByText(/No longer available/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Add to character" })).toBeDisabled();
    expect(recorder.saves).toHaveLength(1);
  });

  describe("Follows class", () => {
    // An option two classes reference, as the import shares Ability Score Improvement: no parent, no level.
    const improvement: PcCatalogOptionDetail = {
      id: 230, kind: "classFeature", name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew", revision: 1,
      sections: [{ text: "Increase your ability scores." }], metadata: {}, choices: [], references: [],
    };
    const atLevel2 = (option: PcCatalogOptionDetail): PcCatalogOptionDetail => ({ ...option, references: [...option.references, {
      relation: "progression", option: { id: improvement.id, kind: improvement.kind, name: improvement.name, source: improvement.source, origin: improvement.origin }, level: 2,
    }] });
    const runeguardClass = atLevel2(runeguard);
    const stonebound = atLevel2({ ...runeguard, id: RUNE_IDS.stonebound, name: "Stonebound", metadata: {}, references: [] });
    const STONEBOUND = "stonebound" as PcClassId;
    const twoClasses = reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build,
      levels: [...runeguardTamsin.build.levels!, ...[4, 5].map(level => ({ level, classId: STONEBOUND, spells: [] }))], classes: [
      ...runeguardTamsin.build.classes, { id: STONEBOUND, origin: { name: "Stonebound", book: "IRONVALE", catalogId: RUNE_IDS.stonebound, catalogRevision: 1, choices: [] }, level: 2, hitDie: 12 },
    ] } });

    async function addImprovement(follows: string) {
      const user = userEvent.setup();
      const { recorder } = renderFeatures({}, twoClasses, { options: [...runeguardCatalog(), runeguardClass, stonebound, improvement] });
      await openAddMenu(user, "Browse catalog");
      const picker = screen.getByRole("dialog", { name: "Add a feature" });
      await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "improvement");
      await user.click(await within(picker).findByRole("option", { name: /Ability Score Improvement/ }));
      await user.click(await within(picker).findByRole("button", { name: "Choose Ability Score Improvement" }));
      const form = await screen.findByRole("form", { name: "Add Ability Score Improvement" });
      const select = within(form).getByRole("combobox", { name: "Follows class" });
      expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["None", "Runeguard 3", "Stonebound 2"]);
      await user.selectOptions(select, follows);
      await user.click(within(form).getByRole("button", { name: "Add to character" }));
      expect(recorder.saves).toHaveLength(1);
      const { build } = recorder.saves[0];
      return { build, added: build.features.find(feature => feature.source.catalogId === improvement.id)! };
    }
    /** Whether the class's plan counts the option as held. */
    const held = (build: PcBuild, option: PcCatalogOptionDetail, classId: PcClassId) => resolveAcquirePlan(option, { build, classId, characterLevel: 5 }).lines
      .find(line => line.apply?.kind === "feature" && line.apply.optionId === improvement.id)?.alreadyPresent ?? false;

    test("a feature added by hand following a class is linked to it, and only that class's plan counts it", async () => {
      const { build, added } = await addImprovement("Stonebound 2");
      expect(added.classId).toBe(STONEBOUND);
      expect(held(build, stonebound, STONEBOUND)).toBe(true);
      expect(held(build, runeguardClass, RUNE_IDS.classId)).toBe(false);
    });

    test("None leaves the feature unlinked, so it counts for every class as before", async () => {
      const { build, added } = await addImprovement("None");
      expect("classId" in added).toBe(false);
      expect(held(build, stonebound, STONEBOUND)).toBe(true);
      expect(held(build, runeguardClass, RUNE_IDS.classId)).toBe(true);
    });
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
    await openAddMenu(user, "Add custom feature");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ember Tattoo");
    await user.type(screen.getByRole("textbox", { name: "Rules text" }), "Glows when fiends are near.{Enter}{Enter}Shed dim light at will.");
    await user.click(screen.getByRole("checkbox", { name: "Combat maneuver" }));
    await user.click(screen.getByRole("checkbox", { name: "Track uses" }));
    const uses = screen.getByRole("spinbutton", { name: "Uses" });
    await user.clear(uses);
    await user.type(uses, "2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Recovers on" }), "Short rest");
    await user.click(screen.getByRole("button", { name: "Add feature" }));

    expect(recorder.saves).toHaveLength(1);
    const { build } = recorder.saves[0];
    const added = build.features.find(feature => feature.name === "Ember Tattoo");
    expect(added).toMatchObject({ category: "other", combatManeuver: true, paragraphs: ["Glows when fiends are near.", "Shed dim light at will."], source: { name: "Custom" } });
    expect(added?.source.catalogId).toBeUndefined();
    const pool = build.pools.find(entry => added?.poolIds?.includes(entry.id));
    expect(pool).toMatchObject({ capacity: 2, recovery: [{ on: "short", kind: "all" }] });
    expect(catalog.calls).toEqual({ searches: [], details: [], spellSearches: [], spellDetails: [], creates: [], updates: [], visibility: [] });
    // The new feature opens in the reader, and the dialog is gone.
    expect(await screen.findByRole("article", { name: "Ember Tattoo" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ember Tattoo" })).toHaveFocus();
  });

  test("an empty name is rejected before anything is sent", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await openAddMenu(user, "Add custom feature");
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    expect(screen.getByText("Enter a name.")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
  });
});

describe("Acquisition level stamping", () => {
  const feature = (extra: Partial<PcFeature> = {}): PcFeature => ({
    id: "new-feature" as PcFeature["id"], name: "New", source: { name: "Custom" }, category: "other", choices: [], paragraphs: [], ...extra,
  });

  test("a new feature takes the current character level, summed over classes", () => {
    const build = { ...nerisVoss.build, classes: nerisVoss.build.classes.map((entry, index) => ({ ...entry, level: index === 0 ? 3 : 2 })) };
    const total = build.classes.reduce((sum, entry) => sum + entry.level, 0);
    expect(addFeature(build, feature()).features.at(-1)?.acquiredAtLevel).toBe(total);
  });

  test("an explicit starter level is kept, and a character without classes is not guessed", () => {
    expect(addFeature(nerisVoss.build, feature({ acquiredAtLevel: 1 })).features.at(-1)?.acquiredAtLevel).toBe(1);
    const classless = { ...nerisVoss.build, classes: [] };
    expect(addFeature(classless, feature()).features.at(-1)).not.toHaveProperty("acquiredAtLevel");
  });

  test("a feature with a new pool is stamped too", () => {
    const added = addFeature(nerisVoss.build, feature(), { capacity: 1, recovery: "long" }).features.at(-1);
    expect(added?.acquiredAtLevel).toBeGreaterThanOrEqual(1);
  });

  test("a custom feature is stamped with the current level on save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures();
    await openAddMenu(user, "Add custom feature");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ember Tattoo");
    await user.click(screen.getByRole("button", { name: "Add feature" }));
    const saved = recorder.saves[0].build.features.find(entry => entry.name === "Ember Tattoo");
    expect(saved?.acquiredAtLevel).toBe(nerisVoss.build.classes.reduce((sum, entry) => sum + entry.level, 0));
  });
});

describe("Compendium drift (design §2 step 8)", () => {
  const driftSheet = (state: "changed" | "removed") => ({
    ...runeguardTamsin, catalogStates: { [`class:${RUNE_IDS.classId}`]: state, [`feature:${RUNE_IDS.wardFeature}`]: "current" as const },
  });
  const changedRuneguard = { ...runeguard, metadata: { ...runeguard.metadata, resources: [{
    ...runeguard.metadata.resources![0], capacity: { kind: "formula" as const, by: "classLevel" as const, factor: 3 },
  }] } };

  test("a changed class shows a notice; the review lists the new rules and confirming sends refreshOrigin", async () => {
    const user = userEvent.setup();
    const runs: PcSheetCommand[] = [];
    const catalog = createFakeCatalog({ options: [changedRuneguard, ...runeguardCatalog().slice(1)] });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("changed"), run: (command, current) => {
        runs.push(command);
        return { kind: "ok", sheet: reprojectSheet(current, { revisions: { ...current.revisions, build: current.revisions.build + 1 } }) };
      } },
    );
    const notices = within(screen.getByRole("region", { name: "Compendium changes" }));
    expect(notices.getByText(/changed in the Compendium/)).toHaveTextContent("Runeguard changed in the Compendium");
    await user.click(notices.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Runeguard" }));
    expect(review.getByText(/Rune Charges uses/).closest("li")).toHaveTextContent("Runeguard level × 2 → Runeguard level × 3");
    // A level-4 feature is not reached at level 3; nothing else is offered.
    expect(review.queryByRole("group", { name: "Also add" })).not.toBeInTheDocument();

    await user.click(review.getByRole("button", { name: "Update Runeguard" }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]).toEqual({ kind: "refreshOrigin", originRef: `class:${RUNE_IDS.classId}`, expected: { build: 5 } });
  });

  test.each([
    ["no Ability Score Improvement feature, which Build asks for", "classFeature", 0],
    ["an Ability Score Improvement feat it grants outright", "feat", 1],
  ] as const)("a class update offers the features it lacks, and %s", async (_which, kind, offered) => {
    const user = userEvent.setup();
    const added = (id: number, name: string, of: "classFeature" | "feat" = "classFeature") => catalogOption({ id, kind: of, name, source: "HB", origin: "homebrew", level: 3 });
    const grown = [added(991, "Ability Score Improvement", kind), added(992, "Rune Sense")];
    const catalog = createFakeCatalog({ options: [
      { ...changedRuneguard, references: [...changedRuneguard.references, ...grown.map(option => ({ relation: option.kind === "feat" ? "grant" as const : "progression" as const, option, level: 3 }))] },
      ...runeguardCatalog().slice(1), ...grown,
    ] });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("changed") },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const also = within(await screen.findByRole("group", { name: "Also add" }));
    expect(also.getByRole("checkbox", { name: "Rune Sense" })).toBeChecked();
    expect(also.queryAllByRole("checkbox", { name: "Ability Score Improvement" })).toHaveLength(offered);
  });

  test("after an update the review names the answers it dropped, though the class no longer drifts", async () => {
    const user = userEvent.setup();
    const ref = `class:${RUNE_IDS.classId}` as const;
    const catalog = createFakeCatalog({ options: [changedRuneguard, ...runeguardCatalog().slice(1)] });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("changed"), run: (_command, current) => ({ kind: "ok", sheet: {
        ...reprojectSheet(current, { revisions: { ...current.revisions, build: current.revisions.build + 1 } }),
        catalogStates: { ...current.catalogStates, [ref]: "current" },
        refreshIssues: [{ field: "choices.rune-path", message: "Rune Path: Ember Rune is no longer offered." }],
      } }) },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    await user.click(within(await screen.findByRole("region", { name: "Update Runeguard" })).getByRole("button", { name: "Update Runeguard" }));

    const done = await screen.findByRole("region", { name: "Runeguard updated" });
    expect(within(done).getByRole("alert")).toHaveTextContent("Rune Path: Ember Rune is no longer offered.");
    expect(screen.queryByText(/changed in the Compendium/)).not.toBeInTheDocument();
    await user.click(within(done).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Compendium changes" })).not.toBeInTheDocument();
  });

  // Unread, an update adds all the character is due. What the player turned down stays off.
  test.each([
    ["offers all it lacks ticked", [], ["grease", "sleep"], 3],
    ["starts a line the player turned down unticked", ["sleep"], ["grease"], 2],
  ])("a changed feat %s", async (_case, down, ticked, sent) => {
    const user = userEvent.setup();
    const runs: PcSheetCommand[] = [];
    const genie = catalogOption({ id: 990, kind: "feat", name: "Genie Magic", source: "FRHoF", origin: "imported", metadata: {
      spellUse: { resourceKey: "wish-magic", castLevelAt: [1, 11, 17] }, spellGroups: [{ id: "spells-1", label: "Spells", ability: "cha" }],
      spellSuggestions: ["grease", "sleep"].map(name => ({ name, source: "xphb", mode: "known" as const, spellGrant: { groupId: "spells-1" } })),
    } });
    const catalog = createFakeCatalog({ options: [genie, ...runeguardCatalog()] });
    const feature: PcFeature = { id: "genie" as PcFeatureId, name: "Genie Magic", source: { name: "Genie Magic", catalogId: 990 }, category: "feat", choices: [], paragraphs: [] };
    const sheet = reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build, features: [...runeguardTamsin.build.features, feature] } });
    const downKeys = resolveAcquirePlan(genie, { build: sheet.build, characterLevel: 3 }).lines.filter(line => down.includes(line.label)).map(line => line.key);
    expect(downKeys).toHaveLength(down.length);
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...sheet, catalogStates: { [`feature:${feature.id}`]: "changed" as const }, turnedDownLines: { [`feature:${feature.id}`]: downKeys } }, run: (command, current) => {
        runs.push(command);
        return { kind: "ok", sheet: reprojectSheet(current, { revisions: { ...current.revisions, build: current.revisions.build + 1 } }) };
      } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Genie Magic" }));
    const also = within(review.getByRole("group", { name: "Also add" }));
    expect(review.queryByText("Only details the sheet does not show changed.")).not.toBeInTheDocument();
    for (const name of ["grease", "sleep"]) expect((also.getByRole("checkbox", { name }) as HTMLInputElement).checked).toBe(ticked.includes(name));
    await user.click(review.getByRole("button", { name: "Update Genie Magic" }));
    await waitFor(() => expect(runs).toHaveLength(1));
    const { keys } = runs[0] as { keys?: string[] };
    expect(keys).toHaveLength(sent);
    for (const key of downKeys) expect(keys).not.toContain(key);
  });

  test("a changed species starts a walking speed the player typed over unticked", async () => {
    const user = userEvent.setup();
    const strider = catalogOption({ id: 985, kind: "species", name: "Strider", source: "HB", origin: "homebrew", metadata: { speeds: { walk: 35, climb: 20 } } });
    const species = { name: "Strider", catalogId: 985, choices: [], applied: ["speed.walk.30"] };
    const { entity } = runeguardTamsin;
    const sheet = reprojectSheet({ ...runeguardTamsin, entity: { ...entity, speeds: { walk: 40 } } }, { build: { ...runeguardTamsin.build, species } });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [strider, ...runeguardCatalog()] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...sheet, catalogStates: { species: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const also = within(await screen.findByRole("group", { name: "Also add" }));
    expect(also.getByRole("checkbox", { name: "Walk speed 35 ft." })).not.toBeChecked();
    expect(also.getByRole("checkbox", { name: "Climb speed 20 ft." })).toBeChecked();
  });

  // The preview of a ticked line reads the option again, as the host does for each new reader of it.
  test.each([
    ["the species gave", 30, true],
    ["the player typed", 40, false],
  ])("a species' review stays open while its options are read again: a walking speed %s", async (_, walk, due) => {
    const user = userEvent.setup();
    const strider = catalogOption({ id: 985, kind: "species", name: "Strider", source: "HB", origin: "homebrew", metadata: { speeds: { walk: 35 } } });
    const species = { name: "Strider", catalogId: 985, choices: [], applied: ["speed.walk.30"] };
    const { entity } = runeguardTamsin;
    const sheet = reprojectSheet({ ...runeguardTamsin, entity: { ...entity, speeds: { walk } } }, { build: { ...runeguardTamsin.build, species } });
    const options = [strider, ...runeguardCatalog()];
    let reads = 0;
    const useDetails: PcCatalogAdapter["useDetails"] = ids => catalogDetailsFrom(ids, useQueries({ queries: ids.map(id => ({
      queryKey: ["option", id], staleTime: 0,
      queryFn: async () => {
        // A review that keeps closing itself would read without end.
        if (++reads > 50) throw new Error("read too often");
        await new Promise(resolve => setTimeout(resolve, 1));
        return options.find(option => option.id === id) ?? null;
      },
    })) }), () => {});
    const { adapter } = createFakeCatalog({ options });
    renderSheet(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PcCatalogAdapterContext.Provider value={{ ...adapter, useDetails }}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>
      </QueryClientProvider>,
      { sheet: { ...sheet, catalogStates: { species: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const line = await screen.findByRole("checkbox", { name: "Walk speed 35 ft." });
    if (!due) await user.click(line);
    await waitFor(() => expect(screen.getByRole("button", { name: "Update Strider" })).toBeEnabled());
    expect(line).toBeInTheDocument();
    expect(line).toBeChecked();
    expect(reads).toBeLessThan(10);
  });

  test("the GM's review leaves out a feature hidden from the players, which the save refuses", async () => {
    const user = userEvent.setup();
    const part = (id: number, name: string) => catalogOption({ id, kind: "classFeature", name, source: "HB", origin: "homebrew", level: 1 });
    const [shown, hidden] = [part(981, "Outer Rune"), part(982, "Hidden Rune")];
    const changed = { ...changedRuneguard, references: [...changedRuneguard.references,
      { relation: "progression" as const, option: shown, level: 1 }, { relation: "progression" as const, option: { ...hidden, hidden: true as const }, level: 1 }] };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ gm: true, options: [changed, shown, hidden, ...runeguardCatalog().slice(1)] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("changed") },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const also = within(await screen.findByRole("group", { name: "Also add" }));
    expect(also.getByRole("checkbox", { name: "Outer Rune" })).toBeChecked();
    expect(also.queryByRole("checkbox", { name: "Hidden Rune" })).not.toBeInTheDocument();
  });

  describe("a held granted spell the option's record no longer lists", () => {
    const option = (spells: string[]) => catalogOption({ id: 991, kind: "feat", name: "Runic Gift", source: "HB", origin: "homebrew", metadata: {
      spellSuggestions: spells.map(name => ({ name, source: "HB", mode: "known" as const })),
    } });
    /** The feat with both spells, then the review of its update by the record this viewer reads now. */
    const review = async (gm: boolean, after?: (sheet: PcSheet) => PcSheet) => {
      const user = userEvent.setup();
      const full = option(["Rune Veil", "Hidden Rune"]);
      const keys = resolveAcquirePlan(full, { build: runeguardTamsin.build, characterLevel: 3 }).lines.map(line => line.key);
      const build = acquireAsServer(runeguardTamsin.build, runeguardTamsin.entity, [{ optionId: full.id, keys }], new Map([[full.id, full]]));
      const feature = build.features.at(-1)!;
      const record = { ...option(["Rune Veil"]), revision: 2, authoring: {} as PcCatalogOptionDetail["authoring"] };
      renderSheet(
        <PcCatalogAdapterContext.Provider value={createFakeCatalog({ gm, options: [record, ...runeguardCatalog()] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
        { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [`feature:${feature.id}`]: "changed" as const } }, run: (_command, current) => ({ kind: "ok", sheet: {
          ...(after?.(current) ?? current), revisions: { ...current.revisions, build: current.revisions.build + 1 }, catalogStates: { [`feature:${feature.id}`]: "current" as const },
        } }) },
      );
      await user.click(screen.getByRole("button", { name: "Review update" }));
      return { user, shown: await screen.findByRole("region", { name: "Update Runic Gift" }) };
    };

    test("a player's review leaves it to the save, and says nothing more when it stays", async () => {
      const { user, shown } = await review(false);
      expect(shown).toHaveTextContent("Checked on save: Hidden Rune.");
      expect(shown).not.toHaveTextContent(/Hidden Rune.*→|Removed|Only details the sheet does not show/);
      await user.click(within(shown).getByRole("button", { name: "Update Runic Gift" }));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Compendium changes" })).not.toBeInTheDocument());
    });

    test("a player reads what went once the save took it", async () => {
      const { user, shown } = await review(false, sheet => reprojectSheet(sheet, { build: { ...sheet.build,
        spellSources: sheet.build.spellSources.map(source => ({ ...source, spells: source.spells.filter(spell => spell.name !== "Hidden Rune") })) } }));
      await user.click(within(shown).getByRole("button", { name: "Update Runic Gift" }));
      const done = await screen.findByRole("region", { name: "Runic Gift updated" });
      expect(within(done).getAllByText("Hidden Rune")).toHaveLength(1);
      expect(done).not.toHaveTextContent("Rune Veil");
    });

    test("the GM's record is complete, so the GM's review names the change", async () => {
      const { shown } = await review(true);
      expect(shown).not.toHaveTextContent("Checked on save");
      expect(within(shown).getByText(/Hidden Rune/).closest("li")).toBeInTheDocument();
    });
  });

  test("a feature the update adds comes with what it grants itself, at any depth, each named before and sent as a save sends it", async () => {
    const user = userEvent.setup();
    const runs: PcSheetCommand[] = [];
    const part = (id: number, name: string, patch: Partial<PcCatalogOptionDetail> = {}) => catalogOption({ id, kind: "classFeature", name, source: "HB", origin: "homebrew", level: 1, ...patch });
    const deep = part(983, "Deep Rune", { metadata: { proficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }] } });
    const late = part(984, "Late Rune", { level: 9 });
    const inner = part(982, "Inner Rune", { references: [{ relation: "feature", option: deep }],
      metadata: { resources: [{ key: "inner", label: "Inner Charges", capacity: { kind: "formula", by: "classLevel", factor: 1 }, recovery: [{ on: "long", kind: "all" }] }] } });
    const outer = part(981, "Outer Rune", { references: [{ relation: "feature", option: inner }, { relation: "feature", option: late }] });
    const changed = { ...changedRuneguard, references: [...changedRuneguard.references, { relation: "progression" as const, option: outer, level: 1 }] };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [changed, outer, inner, deep, late, ...runeguardCatalog().slice(1)] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("changed"), run: (command, current) => {
        runs.push(command);
        return { kind: "ok", sheet: reprojectSheet(current, { revisions: { ...current.revisions, build: current.revisions.build + 1 } }) };
      } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Runeguard" }));
    const also = within(review.getByRole("group", { name: "Also add" }));
    expect(also.queryByRole("checkbox", { name: /Inner Rune/ })).not.toBeInTheDocument();
    expect(also.getByRole("checkbox", { name: "Outer Rune" })).toBeChecked();
    const brought = within(await review.findByRole("group", { name: "Outer Rune also gives" }));
    expect(brought.getByRole("checkbox", { name: "Inner Rune" })).toBeChecked();
    expect(within(review.getByRole("group", { name: "Inner Rune also gives" })).getAllByRole("checkbox").every(box => (box as HTMLInputElement).checked)).toBe(true);
    expect(review.getByRole("checkbox", { name: /Inner Charges/ })).toBeChecked();
    expect(within(review.getByRole("group", { name: "Deep Rune also gives" })).getByRole("checkbox", { name: /Heavy/ })).toBeChecked();
    expect(review.queryByText(/Late Rune/)).not.toBeInTheDocument();

    await user.click(review.getByRole("button", { name: "Update Runeguard" }));
    await waitFor(() => expect(runs).toHaveLength(1));
    const classId = RUNE_IDS.classId;
    expect(runs[0]).toEqual({ kind: "refreshOrigin", originRef: `class:${classId}`, expected: { build: 5 }, keys: [`${changed.id}:feature:981`], acquire: [
      { optionId: 981, classId, keys: ["981:feature:982"] },
      { optionId: 982, classId, keys: ["982:feature:983", "982:pool:inner"] },
      { optionId: 983, classId, keys: ["983:training:armor.heavy"] },
    ] });
  });

  test("keeping a lost rule saves nothing when the update is refused, and once when a retry goes through", async () => {
    const user = userEvent.setup();
    const ref = `class:${NERIS_IDS.wizard}` as const;
    const linked = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, classes: nerisVoss.build.classes.map(entry => entry.id === NERIS_IDS.wizard
      ? { ...entry, origin: { name: "Wizard", book: "XPHB", catalogId: CATALOG_IDS.wizard, choices: [] } } : entry) } });
    const sheet = { ...linked, catalogStates: { [ref]: "changed" as const } };
    let refuse = true;
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet, run: (command, current) => {
        if (refuse) return { kind: "conflict", sheet: current, reason: "The character has changed." };
        if (command.kind !== "refreshOrigin") throw new Error("unexpected command");
        // The server's refresh drops the class's name-keyed rules.
        const build = { ...current.build, classes: current.build.classes.map(entry => entry.id === NERIS_IDS.wizard ? { ...entry, rulesClass: undefined, rules: {} } : entry) };
        return { kind: "ok", sheet: { ...reprojectSheet(current, { build, revisions: { ...current.revisions, build: current.revisions.build + 1 } }), catalogStates: { [ref]: "current" } } };
      } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Wizard" }));
    await user.click(review.getByRole("checkbox", { name: /Arcane Recovery came from the class's name/ }));
    await user.click(review.getByRole("button", { name: "Update Wizard" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(1));
    expect(recorder.saves).toHaveLength(0);

    refuse = false;
    await user.click(await screen.findByRole("button", { name: "Update Wizard" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const counters = recorder.saves[0].build.pools.filter(pool => pool.label === "Arcane Recovery");
    expect(counters).toHaveLength(1);
    expect(recorder.saves[0].build.features.find(feature => feature.id === NERIS_IDS.arcaneRecovery)?.poolIds).toEqual([counters[0].id]);
  });

  test("a changed feature's review shows its earlier and its new rules text", async () => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, sections: [{ text: "Rune Ward: carved deeper." }] }, surge] });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...runeguardTamsin, catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    await user.click(review.getByText("changed"));
    expect(review.getByRole("group", { name: "Before" })).toHaveTextContent("Rune Ward: a Runeguard feature.");
    expect(review.getByRole("group", { name: "Now" })).toHaveTextContent("Rune Ward: carved deeper.");
  });

  test("a background's text is read and edited without its choices, and its review shows the text, also where a held character has none yet", async () => {
    const user = userEvent.setup();
    const acolyte = catalogOptions().find(entry => entry.id === CATALOG_IDS.acolyte)!;
    const changed = { ...acolyte, revision: 2, sections: [{ text: "You serve a new temple." }] };
    const text: PcFeature = {
      id: "acolyte-text" as PcFeatureId, name: "Acolyte", category: "background", choices: [], paragraphs: ["You serve a temple."],
      source: { name: "Acolyte", book: "XPHB", catalogId: acolyte.id, catalogRevision: 1 },
    };
    const sheetWith = (features: PcFeature[]) => ({
      ...reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build, background: { name: "Acolyte", book: "XPHB", catalogId: acolyte.id, choices: [] }, features } }),
      catalogStates: { background: "changed" as const },
    });
    for (const [features, before] of [[[], "none"], [[text], "You serve a temple."]] as const) {
      const { unmount } = renderFeatures({}, sheetWith([...features]), { options: [changed] });
      await user.click(screen.getByRole("button", { name: "Review update" }));
      const review = within(await screen.findByRole("region", { name: "Update Acolyte" }));
      await user.click(review.getByText("changed"));
      expect(review.getByRole("group", { name: "Before" })).toHaveTextContent(before);
      expect(review.getByRole("group", { name: "Now" })).toHaveTextContent("You serve a new temple.");
      unmount();
    }
    renderFeatures({}, sheetWith([text]), { options: [changed] });
    await user.click(screen.getByRole("button", { name: "Hidden features (1)" }));
    expect(rowNames()).toEqual(["Acolyte"]);
    await openFullFeature(user, "Acolyte");
    expect(screen.getByRole("button", { name: "Edit feature" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit choices" })).not.toBeInTheDocument();
  });

  test("the review and the search read linked and tabled rules text as the reader shows it", async () => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, sections: [
      { title: "Runes", text: "Ward Runes\n| d4 | Rune |\n| 1 | {@item Vial|XPHB} |" }, { title: "Tools", text: "- {@item Bell|XPHB}" }, { text: "The ward then fades." },
    ] }, surge] });
    const build = { ...runeguardTamsin.build, features: runeguardTamsin.build.features.map(entry => entry.id === RUNE_IDS.wardFeature
      ? { ...entry, paragraphs: ["You know the {@spell Mending|XPHB} cantrip and read {@item Spell Scroll|XDMG|old scrolls} aloud."] } : entry) };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    await user.click(review.getByText("changed"));
    expect(review.getByRole("group", { name: "Before" })).toHaveTextContent("You know the Mending cantrip and read old scrolls aloud.");
    const now = review.getByRole("group", { name: "Now" });
    expect(within(now).getByRole("cell", { name: "Vial" })).toBeInTheDocument();
    expect(within(now).getByRole("listitem")).toHaveTextContent("Bell");
    expect(within(now).getByText("The ward then fades.").tagName).toBe("P");
    expect(now.textContent).not.toMatch(/[|]|[*]{2}|[{]@/);

    const search = screen.getByRole("searchbox", { name: "Search features" });
    const listed = () => screen.queryAllByRole("button", { name: "Rune Ward" }).length;
    await user.type(search, "know the mending cantrip and read old scrolls");
    expect(listed()).toBeGreaterThan(0);
    await user.clear(search);
    await user.type(search, "XPHB");
    expect(listed()).toBe(0);
  });

  test("08-R7: a feature whose initiative rule changed lists the initiative change, though its text is the same", async () => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, metadata: { ...ward.metadata, changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } }, surge] });
    const build = { ...runeguardTamsin.build, features: runeguardTamsin.build.features.map(entry => entry.id === RUNE_IDS.wardFeature
      ? { ...entry, source: { ...entry.source, applied: ['effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}'] } } : entry) };
    const sheet = reprojectSheet(runeguardTamsin, { build });
    const was = sheet.calculated.initiative.total as number;
    const now = was - 5 + sheet.calculated.proficiency;
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...sheet, catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    const sign = (value: number) => value < 0 ? `−${-value}` : `+${value}`;
    expect(review.getByText("Initiative").closest("li")).toHaveTextContent(`Initiative ${sign(was)} → ${sign(now)}`);
    expect(review.queryByText(/Only details the sheet does not show changed/)).not.toBeInTheDocument();
  });

  // The stored counters stay as they are: only what the sheet calculates from the later option's rule changes.
  test.each<[string, PcCatalogPoolRule, string, string]>([
    ["the uses of an earlier option's free cast", { spell: "Mending Light", of: { name: "Lesser Mark", book: "HB" }, uses: "proficiency" }, "Mending Light (Lesser Mark) uses", "1 → 2"],
    ["the recovery of an earlier option's counter", { resourceKey: "fortitude", shortRest: true }, "Fortitude recovery", "All on long rest → All on short rest · All on long rest"],
  ])("Update that brings a pool rule names %s", async (_, rule, label, change) => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, metadata: { ...ward.metadata, poolRules: [rule] } }, surge] });
    const source = { name: "Lesser Mark", book: "HB" };
    const free = "spell-use-limited-light" as PcManualPoolId;
    const long: PcPoolDefinition["recovery"] = [{ on: "long", kind: "all" }];
    const build: PcBuild = { ...runeguardTamsin.build,
      pools: [...runeguardTamsin.build.pools, { id: free, label: "Lesser Mark", capacity: 1, source, recovery: long },
        { id: "fortitude" as PcManualPoolId, label: "Fortitude", capacity: 0, source, resourceKey: "fortitude", scaling: { kind: "fixed", amount: 1 }, recovery: long }],
      spellSources: [...runeguardTamsin.build.spellSources, { id: "marks" as PcSpellSourceId, origin: source,
        spells: [{ id: "light" as PcSpellId, name: "Mending Light", level: 1, availability: "alwaysPrepared", freeUsePoolId: free }] }] };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    expect(review.getAllByRole("listitem").map(item => item.textContent)).toEqual([`${label} ${change}`]);
    expect(review.queryByText(/Only details the sheet does not show changed/)).not.toBeInTheDocument();
  });

  // A read-only line the update gives, changes or takes away. [before, after, what the review says].
  test.each<[string, PcUnarmedRule[], PcUnarmedRule[], RegExp]>([
    ["a natural attack it newly gives", [], ["claws4"], /^Claws attack none → [+−]\d+, 1d4([+-]\d+)? slashing$/],
    ["a natural attack that changes", ["claws4"], ["claws6"], /^Claws attack [+−]\d+, 1d4([+-]\d+)? slashing → [+−]\d+, 1d6([+-]\d+)? slashing$/],
    ["a natural attack it no longer gives", ["claws4"], [], /^Claws attack [+−]\d+, 1d4([+-]\d+)? slashing → none$/],
    ["an armor weapon it newly gives", [], ["thunderPulse"], /^Thunder Pulse attack none → [+−]\d+, 1d8([+-]\d+)? thunder$/],
  ])("Update names %s", async (_, was, now, line) => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, metadata: { ...ward.metadata, unarmedRules: now } }, surge] });
    const build = { ...runeguardTamsin.build, features: runeguardTamsin.build.features.map(entry => entry.id === RUNE_IDS.wardFeature
      ? { ...entry, classId: RUNE_IDS.classId, source: { ...entry.source, applied: was.map(rule => `effect.unarmed=${rule}`) } } : entry) };
    const armor = { rowId: "armor", name: "Leather Armor", quantity: 1, equipped: true, rules: { category: "light armor" } } as PcInventoryRow;
    const sheet = { ...runeguardTamsin, inventory: { ...runeguardTamsin.inventory, items: [armor] } };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(sheet, { build }), catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    expect(review.getAllByRole("listitem").map(item => item.textContent)).toEqual([expect.stringMatching(line)]);
  });

  test("Update from before the attack counts lists what the feature gives now, and not that only hidden details changed", async () => {
    const user = userEvent.setup();
    const [runeguardRow, sight, ward, surge] = runeguardCatalog();
    const catalog = createFakeCatalog({ options: [runeguardRow, sight, { ...ward, revision: 2, metadata: { ...ward.metadata, attacksByLevel: [2], pactWeaponAttacks: 3 } }, surge] });
    // The count is the linked class's, so the feature names its class as a linked one does.
    const build = { ...runeguardTamsin.build, features: runeguardTamsin.build.features.map(entry => ({ ...entry, classId: RUNE_IDS.classId })) };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [`feature:${RUNE_IDS.wardFeature}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Rune Ward" }));
    expect(review.getByText("Attacks per action").closest("li")).toHaveTextContent("Attacks per action 1 → 2");
    expect(review.getByText("Pact weapon attacks").closest("li")).toHaveTextContent(/3$/);
    expect(review.queryByText(/Only details the sheet does not show changed/)).not.toBeInTheDocument();
  });

  test("Update of a subclass that takes a class feature's place lists that feature as removed before saving", async () => {
    const user = userEvent.setup();
    const stalker = catalogOption({ id: 963, kind: "subclass", name: "Stalker", source: "WoW", origin: "imported",
      metadata: { replacesClassFeatures: [{ name: "Roving", source: "XPHB", level: 6 }] } });
    const classId = RUNE_IDS.classId;
    const roving = { id: "feature-roving" as PcFeatureId, name: "Roving", level: 6, classId, category: "class", paragraphs: ["Faster."], choices: [],
      // Given by the class, as its award mark says.
      source: { name: "Roving", book: "XPHB", catalogId: 964, applied: [`award.class:${classId}`] } } as unknown as PcFeature;
    const build = { ...runeguardTamsin.build, features: [...runeguardTamsin.build.features, roving],
      classes: runeguardTamsin.build.classes.map(entry => entry.id === classId ? { ...entry, subclass: { name: "Stalker", catalogId: 963, choices: [] } } : entry) };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [stalker] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [`subclass:${classId}`]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Stalker" }));
    expect(review.getByText("Roving").closest("li")).toHaveTextContent("Roving On the sheet → Removed");
  });

  test.each([["not taken yet", [], true], ["taken already", ["replaced.species-spells"], false]])(
    "a lineage that replaces species benefits, %s: the review says so only while there is something to take, and the update lists it",
    async (_when, applied, takes) => {
      const user = userEvent.setup();
      const winged = catalogOption({ id: 962, kind: "lineage", name: "Winged", source: "SCAG", origin: "imported", metadata: { replacesParentGrants: ["species-spells"] } });
      const tiefling = catalogOption({ id: 961, kind: "species", name: "Tiefling", source: "PHB", origin: "imported",
        choices: [{ kind: "lineage", key: "lineage", label: "Lineage", count: 1, options: [winged] }] });
      const id = "feature-winged" as PcFeatureId;
      const ref = `feature:${id}` as const;
      const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build,
        species: { name: "Tiefling", catalogId: 961, applied, choices: [{ key: "lineage", selections: [{ key: "962", label: "Winged", catalogId: 962 }] }] },
        features: [...nerisVoss.build.features, { id, name: "Winged", kind: "species", description: "", source: { name: "Winged", catalogId: 962 },
          choices: [], from: { ref: "species", choice: "lineage" } } as unknown as PcFeature] } });
      renderSheet(
        <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [tiefling, winged] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
        { sheet: { ...sheet, catalogStates: { [ref]: "changed" } }, run: (_command, current) => ({ kind: "ok", sheet: { ...current, catalogStates: { [ref]: "current" },
          ...(takes ? { refreshIssues: [{ field: "species.replaced", message: "Darkness" }] } : {}) } }) },
      );
      await user.click(screen.getByRole("button", { name: "Review update" }));
      const review = within(await screen.findByRole("region", { name: "Update Winged" }));
      const said = () => [/The lineage replaces benefits of the species/, /Only details the sheet does not show changed/].map(text => review.queryByText(text) !== null);
      expect(said()[0]).toBe(takes);
      expect(said()).not.toEqual([true, true]);
      await user.click(review.getByRole("button", { name: "Update Winged" }));
      const lists = () => screen.queryAllByRole("alert").map(alert => [...alert.querySelectorAll("p, li")].map(line => line.textContent));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Update Winged" })).not.toBeInTheDocument());
      expect(lists()).toEqual(takes ? [["Winged updated from the Compendium.", "The lineage replaced these benefits of the species:", "Darkness"]] : []);
    });

  /** Neris as a Winged Tiefling whose lineage changed; `nested` is the answer to a question Winged itself asks. */
  function wingedNeris(nested?: { key: string; label: string; catalogId?: number }) {
    const winged = catalogOption({ id: 962, kind: "lineage", name: "Winged", source: "SCAG", origin: "imported", metadata: { replacesParentGrants: ["species-spells"] } });
    const tiefling = catalogOption({ id: 961, kind: "species", name: "Tiefling", source: "PHB", origin: "imported",
      choices: [{ kind: "lineage", key: "lineage", label: "Lineage", count: 1, options: [winged] }] });
    const id = "feature-winged" as PcFeatureId;
    const ref = `feature:${id}` as const;
    const sheet: PcSheet = { ...reprojectSheet(nerisVoss, { build: { ...nerisVoss.build,
      species: { name: "Tiefling", catalogId: 961, applied: [], choices: [{ key: "lineage", selections: [{ key: "962", label: "Winged", catalogId: 962 }] }] },
      features: [...nerisVoss.build.features, { id, name: "Winged", kind: "species", description: "", source: { name: "Winged", catalogId: 962 },
        choices: nested ? [{ key: "lineage", selections: [nested] }] : [], from: { ref: "species", choice: "lineage" } } as unknown as PcFeature] } }),
      catalogStates: { [ref]: "changed" } };
    return { winged, tiefling, ref, sheet };
  }

  test.each([["its nested lineage is hidden", true], ["the species cannot be read", false]])("the review promises no loss when %s", async (_when, nested) => {
    const user = userEvent.setup();
    const { winged, tiefling, sheet } = wingedNeris(nested ? { key: "nested", label: "Hidden" } : undefined);
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: nested ? [tiefling, winged] : [winged] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Winged" }));
    expect(await review.findByText(/If this update takes any, it lists them/)).toBeInTheDocument();
    expect(review.queryByText(/Update takes those|Only details the sheet does not show changed/)).not.toBeInTheDocument();
  });

  test("an update whose reply was lost still lists what the character no longer has", async () => {
    const user = userEvent.setup();
    const { winged, tiefling, sheet, ref } = wingedNeris();
    const [source] = sheet.build.spellSources.filter(entry => entry.spells.length > 0);
    const saved: PcSheet = { ...reprojectSheet(sheet, { build: { ...sheet.build, spellSources: sheet.build.spellSources.map(entry =>
      entry === source ? { ...entry, spells: entry.spells.slice(1) } : entry) } }),
      catalogStates: { [ref]: "current" }, revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 } };
    let answered = false;
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [tiefling, winged] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet, run: () => { answered = true; return { kind: "failed", message: "Lost.", retryable: true }; }, refresh: () => answered ? saved : sheet },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Winged" }));
    await user.click(await review.findByRole("button", { name: "Update Winged" }));
    await user.click(await review.findByRole("button", { name: "Retry" }));
    const done = within(await screen.findByRole("region", { name: "Winged updated" }));
    expect(done.getAllByRole("listitem").map(item => item.textContent)).toEqual([source.spells[0].name]);
  });

  /** Neris with a subclass that changed, and a spell its counter casts free. */
  function guidedNeris(applied: string[] = []) {
    const [first] = nerisVoss.build.classes;
    const ref = `subclass:${first.id}` as const;
    const guide = catalogOption({ id: 964, kind: "subclass", name: "Way of the Guide", source: "PHB", origin: "imported", metadata: {} });
    const source = nerisVoss.build.spellSources.find(entry => entry.spells.length > 0)!;
    const [spell] = source.spells;
    const poolId = "option:964:sanctuary" as PcPoolId;
    const sheet: PcSheet = { ...reprojectSheet(nerisVoss, { build: { ...nerisVoss.build,
      classes: nerisVoss.build.classes.map(entry => entry === first ? { ...entry, subclass: { name: guide.name, catalogId: 964, choices: [], applied } } : entry),
      spellSources: nerisVoss.build.spellSources.map(entry => entry === source ? { ...entry, spells: [{ ...spell, freeUsePoolId: poolId }, ...entry.spells.slice(1)] } : entry),
      pools: [...nerisVoss.build.pools, { id: poolId, label: guide.name, resourceKey: "sanctuary", source: { name: guide.name, catalogId: 964 }, capacity: 1,
        scaling: { by: "fixed", value: 1 }, recovery: [{ on: "long", kind: "all" }] } as unknown as PcBuild["pools"][number]],
      training: { ...nerisVoss.build.training, languages: [...nerisVoss.build.training.languages, "Gnomish"] },
    } }), catalogStates: { [ref]: "changed" } };
    return { guide, ref, sheet, spell, poolId };
  }

  test("an update that takes a counter names it in the review, and not again after it", async () => {
    const user = userEvent.setup();
    const { guide, ref, sheet, spell, poolId } = guidedNeris();
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [guide] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet, run: (_command, current) => ({ kind: "ok", sheet: { ...reprojectSheet(current, { build: { ...current.build, pools: current.build.pools.filter(pool => pool.id !== poolId) } }),
        catalogStates: { [ref]: "current" } } }) },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: `Update ${guide.name}` }));
    expect(review.getByText(`${spell.name} (${guide.name}) counter`).closest("li")).toHaveTextContent("On the sheet → Removed");
    expect(review.queryByText(/Only details the sheet does not show changed/)).not.toBeInTheDocument();
    await user.click(review.getByRole("button", { name: `Update ${guide.name}` }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Compendium changes" })).not.toBeInTheDocument());
  });

  test.each([
    ["is listed after it", [], ["Gnomish language"]],
    ["is not listed twice when a dropped answer names it", [{ field: "choices.language", message: "Languages no longer fits and was removed: Gnomish." }], ["Languages no longer fits and was removed: Gnomish."]],
  ])("a language only the server can take with an update %s", async (_when, refreshIssues, listed) => {
    const user = userEvent.setup();
    const { guide, ref, sheet, poolId } = guidedNeris(["grant.language-gnomish=language:gnomish"]);
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [guide] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet, run: (_command, current) => ({ kind: "ok", sheet: { ...reprojectSheet(current, { build: { ...current.build, pools: current.build.pools.filter(pool => pool.id !== poolId),
        training: { ...current.build.training, languages: current.build.training.languages.filter(name => name !== "Gnomish") } } }),
        catalogStates: { [ref]: "current" }, ...(refreshIssues.length > 0 ? { refreshIssues } : {}) } }) },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: `Update ${guide.name}` }));
    expect(review.getByText(/no longer gives some of this training/)).toBeInTheDocument();
    await user.click(review.getByRole("button", { name: `Update ${guide.name}` }));
    const done = within(await screen.findByRole("region", { name: `${guide.name} updated` }));
    expect(done.getAllByRole("listitem").map(item => item.textContent)).toEqual(listed);
  });

  test("a change made in the Compendium elsewhere shows once the Features tab opens or the page is looked at again", async () => {
    const ref = `class:${RUNE_IDS.classId}` as const;
    let server: PcSheet = { ...runeguardTamsin, catalogStates: { [ref]: "current" } };
    const catalog = createFakeCatalog({ options: runeguardCatalog() });
    const { unmount } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...runeguardTamsin, catalogStates: { [ref]: "current" } }, refresh: () => server },
    );
    expect(screen.queryByText(/changed in the Compendium/)).not.toBeInTheDocument();

    // The GM edits Runeguard in another browser while the tab stays open; the player comes back to the page.
    server = { ...server, catalogStates: { [ref]: "changed" } };
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByText(/changed in the Compendium/)).toHaveTextContent("Runeguard changed in the Compendium");
    unmount();

    // Opening the tab reads the sheet again.
    server = { ...server, catalogStates: { [ref]: "removed" } };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...runeguardTamsin, catalogStates: { [ref]: "current" } }, refresh: () => server },
    );
    expect(await screen.findByText(/removed from the Compendium/)).toBeInTheDocument();
  });

  // 05-R4: the review says which picks the update turns into grants, and offers no second copy.
  test("a subclass update that now grants a held pick says the pick reopens and offers nothing more to add", async () => {
    const user = userEvent.setup();
    const ref = `subclass:${RUNE_IDS.classId}` as const;
    const attunement = catalogOption({ id: 781, kind: "optionalFeature", name: "Elemental Attunement", source: "PHB", origin: "imported", families: ["ED"], sections: [{ text: "Attune." }] });
    const pickAt3 = { kind: "optionalFeature" as const, key: "optionalfeatureProgression-1-3", label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level: 3 };
    const tradition = catalogOption({ id: 784, kind: "subclass", name: "Way of the Four Elements", source: "PHB", origin: "imported", revision: 2, choices: [pickAt3],
      references: [{ relation: "grant", option: { id: 781, kind: "optionalFeature", name: "Elemental Attunement", source: "PHB", origin: "imported", families: ["ED"] }, level: 3 }] });
    const picked: PcFeature = { id: "feature-attunement" as PcFeatureId, name: "Elemental Attunement", source: { name: "Elemental Attunement", catalogId: 781, catalogRevision: 1 },
      category: "class", level: 3, classId: RUNE_IDS.classId, from: { ref, choice: pickAt3.key }, choices: [], paragraphs: ["Attune."] };
    const build: PcBuild = { ...runeguardTamsin.build, features: [...runeguardTamsin.build.features, picked], classes: runeguardTamsin.build.classes.map(entry => ({
      ...entry, subclass: { name: "Way of the Four Elements", catalogId: 784, catalogRevision: 1,
        choices: [{ key: pickAt3.key, selections: [{ key: "pick-1", label: "Elemental Attunement", catalogId: 781 }] }] },
    })) };
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...runeguardCatalog(), tradition, attunement] }).adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: { ...reprojectSheet(runeguardTamsin, { build }), catalogStates: { [ref]: "changed" as const } } },
    );
    await user.click(screen.getByRole("button", { name: "Review update" }));
    const review = within(await screen.findByRole("region", { name: "Update Way of the Four Elements" }));
    expect(review.getByRole("list", { name: "Answers that reopen" })).toHaveTextContent(
      "Elemental Disciplines: Way of the Four Elements now grants Elemental Attunement, which stays as that grant and no longer counts as a pick. Choose another.");
    expect(review.queryByRole("group", { name: "Also add" })).not.toBeInTheDocument();
  });

  test("a removed class shows the notice without an update", () => {
    const catalog = createFakeCatalog({ options: runeguardCatalog().slice(1) });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><FeaturesTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: driftSheet("removed") },
    );
    const notices = within(screen.getByRole("region", { name: "Compendium changes" }));
    expect(notices.getByText(/removed from the Compendium/)).toHaveTextContent("Runeguard was removed from the Compendium. Tamsin Reed keeps its copy.");
    expect(notices.queryByRole("button", { name: "Review update" })).not.toBeInTheDocument();
  });
});

// ─── 12-R1: Add keeps the selected spell package's full answer ──────────────────────────────────────────

describe("Adding a feat with alternative spell packages (12-R1)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const pick = (id: string, level: number): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-1`, label: `Level ${level} spell`, count: 1, filter: { levels: [level], classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const studied: PcCatalogOptionDetail = {
    id: 1800, kind: "feat", name: "Studied Initiate", source: "XPHB", origin: "imported", sections: [{ text: "Two traditions." }], references: [],
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "spells-1", label: "Spell package 1" }, { id: "spells-2", label: "Spell package 2" }] }],
      spellGroups: [{ id: "spells-1", label: "Spell package 1", branch: pkg("spells-1") }, { id: "spells-2", label: "Spell package 2", branch: pkg("spells-2") }],
    },
    choices: [pick("spells-1", 1), pick("spells-2", 2)],
  };

  async function openForm(user: ReturnType<typeof userEvent.setup>) {
    const view = renderFeatures({}, nerisVoss, { options: [studied] });
    await openAddMenu(user, "Browse catalog");
    const picker = screen.getByRole("dialog", { name: "Add a feature" });
    await user.click(await within(picker).findByRole("option", { name: /Studied Initiate/ }));
    await user.click(await within(picker).findByRole("button", { name: "Choose Studied Initiate" }));
    return { ...view, form: within(await screen.findByRole("form", { name: "Add Studied Initiate" })) };
  }

  test("the second package and its spell are saved with the package answer; the first package's draft is left behind", async () => {
    const user = userEvent.setup();
    const { recorder, form } = await openForm(user);
    await user.click(await form.findByRole("button", { name: "Spell package 1" }));
    await user.click(form.getByRole("checkbox", { name: "Magic Missile" }));
    await user.click(form.getByRole("button", { name: "Spell package 2" }));
    await user.click(form.getByRole("checkbox", { name: "Misty Step" }));
    expect(form.queryByRole("checkbox", { name: "Magic Missile" })).toBeNull();
    const summary = within(screen.getByRole("region", { name: "Summary" }));
    expect(summary.getByText(/Spell package: Spell package 2/)).toBeVisible();
    expect(summary.queryByText(/Magic Missile/)).toBeNull();
    await user.click(form.getByRole("button", { name: "Add to character" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [{ build, acquire }] = recorder.saves;
    const added = build.features.find(feature => feature.source.catalogId === studied.id)!;
    expect(added.choices.map(choice => choice.key)).toEqual(["branch.spell-package", "spells-2-known-1"]);
    expect(added.choices[0].selections[0].key).toBe("spells-2");
    expect(JSON.stringify(acquire)).not.toContain("spells-1-known-1");
  });
});

describe("Current feature dice", () => {
  const rogue = "rogue" as PcClassId;
  const fighter = "fighter" as PcClassId;
  const sneak: PcFeature = {
    id: "sneak" as PcFeatureId, name: "Sneak Attack", category: "class", level: 1, classId: rogue, choices: [],
    source: { name: "Sneak Attack", book: "XPHB", applied: ["effect.dice=1d6,1d6,2d6,2d6,3d6,3d6,4d6"] },
    paragraphs: ["Once per turn, deal extra damage.", "You must have advantage."],
  };
  const nyx = (level: number, features = [sneak]) => reprojectSheet(emptyCaster, { build: {
    ...emptyCaster.build, startingClassId: rogue, features,
    classes: [{ id: rogue, origin: { name: "Rogue" }, hitDie: 8, level }, { id: fighter, origin: { name: "Fighter" }, hitDie: 10, level: 1 }],
    levels: Array.from({ length: level + 1 }, (_, index) => ({ level: index + 1, classId: index < level ? rogue : fighter, spells: [] })),
  } });

  test("Nyx's redacted Rogue 6 feature keeps its rules and reads 3d6 even with a Fighter level", async () => {
    const user = userEvent.setup();
    renderFeatures({}, nyx(6));
    expect(within(acquiredList()).getByText("3d6")).toBeVisible();
    await user.click(screen.getByRole("button", { name: sneak.name }));
    const peek = within(screen.getByRole("dialog", { name: sneak.name }));
    expect(peek.getByText("3d6")).toBeVisible();
    await user.click(peek.getByRole("button", { name: "Open full feature" }));
    const article = screen.getByRole("article", { name: sneak.name });
    expect(within(article).getByText("3d6")).toBeVisible();
    expect(article).toHaveTextContent("Catalog entry hidden");
    for (const paragraph of sneak.paragraphs) expect(article).toHaveTextContent(paragraph);
  });

  test("a species' breath reads its die and DC in the row, the peek and the full feature, each once", async () => {
    const user = userEvent.setup();
    const value = (mark: object) => `effect.value=${JSON.stringify(mark)}`;
    const dragonborn = { name: "Dragonborn", catalogId: 4800, choices: [] };
    const text: PcFeature = { id: "species-text" as PcFeatureId, name: "Dragonborn", category: "species", choices: [], paragraphs: ["Breath."],
      source: { name: "Dragonborn", catalogId: 4800 } };
    const sheet = nyx(6, [text]);
    renderFeatures({}, reprojectSheet(sheet, { build: { ...sheet.build, species: { ...dragonborn, applied: [
      value({ kind: "dice", label: "Breath Weapon", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 10 }, { level: 5, count: 2, faces: 10 }] }),
      value({ kind: "dc", label: "Breath Weapon", abilities: ["con"] }),
    ] } } }));
    const modifier = sheet.calculated.abilities.con.modifier;
    // Character level 7, Proficiency Bonus 3.
    const chips = ["Breath Weapon 2d10", `Breath Weapon DC ${11 + modifier}`];
    for (const chip of chips) expect(within(acquiredList()).getByText(chip)).toBeVisible();
    await user.click(screen.getByRole("button", { name: text.name }));
    const peek = within(screen.getByRole("dialog", { name: text.name }));
    for (const chip of chips) expect(peek.getByText(chip)).toBeVisible();
    await user.click(peek.getByRole("button", { name: "Open full feature" }));
    for (const chip of chips) expect(within(screen.getByRole("article", { name: text.name })).getByText(chip)).toBeVisible();
  });

  test("Undo from Rogue 5 to 4 returns Sneak Attack to 2d6", () => {
    const five = nyx(5);
    const before = renderFeatures({}, five);
    expect(within(acquiredList()).getByText("3d6")).toBeVisible();
    before.unmount();
    const undo = resolveChangePlan(five, { kind: "removeLevels", fromLevel: 5 }, new Map());
    renderFeatures({}, reprojectSheet(five, { build: undo.build }));
    expect(within(acquiredList()).getByText("2d6")).toBeVisible();
  });

  test("each copy reads only its own class and valid mark", () => {
    const copy = (id: string, patch: Partial<PcFeature>): PcFeature => ({ ...sneak, id: id as PcFeatureId, ...patch });
    renderFeatures({}, nyx(4, [
      sneak, copy("second", { classId: fighter }), copy("unlinked", { classId: undefined }),
      copy("typed", { source: { name: sneak.name } }), copy("stale", { source: { name: sneak.name, applied: ["effect.dice=9d99"] } }),
      copy("homebrew", { name: "Radiance", source: { name: "Radiance", catalogId: 4900, applied: ["effect.dice=1d8,2d8"] } }),
    ]));
    expect(within(acquiredList()).getAllByText(/^\d+d\d+$/).map(node => node.textContent).sort()).toEqual(["1d6", "2d6", "2d8"]);
  });

  test("a 2014 Barbarian 20 reads Unlimited Rages in the list, the full feature and its Configure rule, with nothing to spend", async () => {
    const user = userEvent.setup();
    const pool = "rages" as PcManualPoolId;
    const feature: PcFeature = { id: "rage" as PcFeatureId, name: "Rage", category: "class", classId: fighter, level: 1, poolIds: [pool],
      source: { name: "Rage" }, paragraphs: ["You can imagine a wild fury."], choices: [] };
    renderFeatures({}, reprojectSheet(emptyCaster, { build: {
      ...emptyCaster.build, startingClassId: fighter, features: [feature], classes: [{ id: fighter, origin: { name: "Barbarian" }, level: 20, hitDie: 12 }],
      levels: Array.from({ length: 20 }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
      pools: [{ id: pool, label: "Rages", capacity: 0, source: { name: "Barbarian" }, recovery: [{ on: "long", kind: "all" }],
        scaling: { kind: "table", by: "classLevel", classId: fighter, table: [2, 2, 3, 3, 3, 4], unlimitedFrom: 20 } }],
    } }));
    expect(within(acquiredList()).getByLabelText("Rages: unlimited uses")).toHaveTextContent("Unlimited");
    await openFullFeature(user, "Rage");
    expect(screen.getByRole("status", { name: "Rages remaining" })).toHaveTextContent(/^Unlimited$/);
    expect(screen.queryByRole("button", { name: /(Spend|Restore) one/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Configure uses/ }));
    expect(screen.getByText("Unlimited · Barbarian level table, unlimited from level 20")).toBeVisible();
  });

  test.each([["Brakka", "Fighter", "Trip Attack"], ["Garona", "Warrior", "Mortal Strike"]])(
    "%s at level 13 has one Superiority Dice counter and no spend control on the maneuver", async (_, name, maneuver) => {
      const user = userEvent.setup();
      const pool = "superiority" as PcManualPoolId;
      const feature: PcFeature = {
        id: "combat" as PcFeatureId, name: "Combat Superiority", category: "subclass", classId: fighter, level: 3, poolIds: [pool],
        source: { name: "Combat Superiority", catalogId: 4001, applied: ["effect.dice=4d8,4d8,4d8,4d8,4d8,4d8,5d8,5d8,5d8,5d10"] },
        paragraphs: ["You learn maneuvers."], choices: [{ key: "maneuvers", selections: [{ key: "pick", label: maneuver, catalogId: 4002 }] }],
      };
      const sheet = reprojectSheet(emptyCaster, { build: {
        ...emptyCaster.build, startingClassId: fighter, features: [feature],
        classes: [{ id: fighter, origin: { name }, level: 13, hitDie: 10 }],
        levels: Array.from({ length: 13 }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
        pools: [{ id: pool, label: "Superiority Dice", resourceKey: "superiority-dice", capacity: 5,
          source: feature.source, recovery: [{ on: "short", kind: "all" }] }],
      } });
      renderFeatures({}, { ...sheet, featureCatalog: { 4002: { kind: "optionalFeature", family: "maneuver", origin: "imported", revision: 1 } } });
      expect(rowNames(featureGroup("Combat maneuvers"))).toEqual([maneuver]);
      expect(within(acquiredList()).getByText("5d10")).toBeVisible();
      expect(within(acquiredList()).getByLabelText("Superiority Dice: 5 of 5 uses")).toBeVisible();
      await openFullFeature(user, maneuver);
      expect(screen.queryByRole("button", { name: /Spend one/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Open source feature" }));
      expect(screen.getByText("5d10")).toBeVisible();
      expect(screen.getByRole("button", { name: "Spend one Superiority Dice use" })).toBeVisible();
    },
  );
});

// catalog-resource-costs 04 (design §§3–4): held maneuvers are real features that borrow Combat Superiority's pool by its ID.
describe("Held maneuvers paying Superiority Dice", () => {
  const fighter = "fighter" as PcClassId;
  const dice = "pool-dice" as PcManualPoolId;
  const own = "pool-own" as PcManualPoolId;
  const provider: PcFeature = {
    id: "combat" as PcFeatureId, name: "Combat Superiority", category: "subclass", classId: fighter, level: 3, poolIds: [dice],
    source: { name: "Combat Superiority", catalogId: 4001 }, paragraphs: ["You learn maneuvers."], choices: [],
  };
  const maneuver = (id: string, name: string, catalogId: number): PcFeature => ({
    id: id as PcFeatureId, name, category: "class", classId: fighter, level: 3, poolIds: [dice], choices: [], paragraphs: [`${name} rules.`],
    source: { name, catalogId, applied: ["consumes.superiority-dice"] },
  });
  const ambush = maneuver("ambush", "Ambush", 4002);
  const trip = maneuver("trip", "Trip Attack", 4003);
  // 03-R1: a feat that kept a one-die cost from an earlier draft has no class owner, so the server never links it.
  const lucky: PcFeature = { id: "lucky" as PcFeatureId, name: "Lucky Step", category: "feat", level: 3, choices: [], paragraphs: ["Step."], source: { name: "Lucky Step", catalogId: 4004, applied: ["consumes.superiority-dice"] } };
  const breath: PcFeature = { id: "breath" as PcFeatureId, name: "Second Breath", category: "other", poolIds: [own], choices: [], paragraphs: ["Breathe."], source: { name: "Custom" } };
  const pools: PcPoolDefinition[] = [
    { id: dice, label: "Superiority Dice", resourceKey: "superiority-dice", capacity: 0, source: provider.source,
      scaling: { kind: "fixed", amount: 4, classId: fighter }, recovery: [{ on: "short", kind: "all" }] },
    { id: own, label: "Second Breath", capacity: 1, source: { name: "Custom" }, recovery: [{ on: "short", kind: "all" }] },
  ];
  const brakka = { ...reprojectSheet(emptyCaster, { build: {
    ...emptyCaster.build, startingClassId: fighter, features: [provider, ambush, trip, lucky, breath], pools,
    classes: [{ id: fighter, origin: { name: "Fighter", catalogId: 4000, choices: [] }, level: 3, hitDie: 10 }],
    levels: Array.from({ length: 3 }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
  } }), featureCatalog: { 4002: { kind: "optionalFeature", family: "maneuver", origin: "imported", revision: 1 }, 4003: { kind: "optionalFeature", family: "maneuver", origin: "imported", revision: 1 } } } as PcSheet;
  const counts = () => within(acquiredList()).getAllByLabelText(/^Superiority Dice: \d of 4 uses$/).map(node => node.getAttribute("aria-label"));

  test("one press on a held maneuver spends one die by the shared pool's ID, and every holder reads the new count", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({}, brakka);
    expect(rowNames(featureGroup("Combat maneuvers"))).toEqual(["Ambush", "Trip Attack"]);
    expect(counts()).toEqual(Array(3).fill("Superiority Dice: 4 of 4 uses"));
    await openFullFeature(user, "Ambush");
    await user.click(screen.getByRole("button", { name: "Spend one Superiority Dice use" }));
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: dice, amount: 1, expected: { build: brakka.revisions.build, play: brakka.revisions.play } }]);
    expect(await screen.findByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("3 / 4");
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    expect(counts()).toEqual(Array(3).fill("Superiority Dice: 3 of 4 uses"));
    expect(within(acquiredList()).getByLabelText("Second Breath: 1 of 1 uses")).toBeVisible();
  });

  // 04-R1: a press queued behind one refused by an unlink elsewhere is not moved to the changed build, where Combat
  // Superiority would still pay it.
  test("a second Spend queued on Ambush behind one refused by an unlink elsewhere is not sent against the changed build", async () => {
    const user = userEvent.setup();
    const unlinked = reprojectSheet(brakka, {
      build: { ...brakka.build, features: brakka.build.features.map(feature => feature.id === ambush.id ? { ...feature, poolIds: [] } : feature) },
      revisions: { ...brakka.revisions, build: brakka.revisions.build + 1 },
    });
    const first = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: brakka, run: (command, current) => (recorder.runs.length === 1 ? first.promise : applyLocally(current, command)) },
    );
    await openFullFeature(user, "Ambush");
    const spend = screen.getByRole("button", { name: "Spend one Superiority Dice use" });
    await user.click(spend);
    await user.click(spend);
    expect(recorder.runs).toHaveLength(1);
    await act(async () => first.resolve({ kind: "conflict", sheet: { ...unlinked, featureCatalog: brakka.featureCatalog }, reason: "The character has changed." }));
    await user.click(await screen.findByRole("button", { name: /^Back/ }));
    await waitFor(() => expect(counts()).toEqual(Array(2).fill("Superiority Dice: 4 of 4 uses")));
    expect(recorder.runs).toHaveLength(1);
  });

  test("in a fight a card offers what its feature does, each of several by its own name", async () => {
    const user = userEvent.setup();
    const use = (name: string) => ({ key: name.toLowerCase(), name, steps: [] });
    const option = { kind: "optionalFeature", family: "maneuver", origin: "imported", revision: 1 } as const;
    const started = vi.fn();
    renderSheet(adapter => (
      <PcSheetAdapterContext value={{ ...adapter, useInEncounter: started }}>
        <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>
      </PcSheetAdapterContext>
    ), { sheet: { ...brakka, featureCatalog: { 4002: { ...option, uses: [use("Hide")] }, 4003: { ...option, uses: [use("Trip"), use("Throw")] } } } });
    const offered = () => screen.getAllByRole("button", { name: /^Use in encounter/ }).map(button => [button.getAttribute("aria-label"), button.textContent]);
    await openFullFeature(user, "Ambush");
    expect(offered()).toEqual([["Use in encounter: Hide", "Use in encounter"]]);
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await openFullFeature(user, "Trip Attack");
    expect(offered()).toEqual([["Use in encounter: Trip", "Trip"], ["Use in encounter: Throw", "Throw"]]);
    await user.click(screen.getByRole("button", { name: "Use in encounter: Throw" }));
    expect(started).toHaveBeenCalledExactlyOnceWith({ kind: "feature", featureId: "trip", use: "throw" });
  });

  test("a feat holding a cost without a class owner shows no dice and no spend control", async () => {
    const user = userEvent.setup();
    renderFeatures({}, brakka);
    const row = within(acquiredList()).getByRole("button", { name: "Lucky Step" }).closest("li")!;
    expect(within(row).queryByLabelText(/Superiority Dice/)).toBeNull();
    await openFullFeature(user, "Lucky Step");
    expect(screen.queryByRole("button", { name: /^Spend one/ })).toBeNull();
  });

  test("Stop tracking on Ambush in Edit feature sends only its unlink: the pool, Trip Attack, the provider and the own counter stay", async () => {
    const user = userEvent.setup();
    const spent = reprojectSheet(brakka, { play: { ...brakka.play, spent: { [dice]: 1, [own]: 1 } } });
    const { recorder } = renderFeatures({ focus: { featureId: ambush.id } }, { ...spent, featureCatalog: brakka.featureCatalog });
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    const uses = screen.getByRole("group", { name: "Superiority Dice uses" });
    expect(uses).toHaveTextContent("shared with Combat Superiority, Trip Attack");
    await user.click(within(uses).getByRole("checkbox", { name: "Track uses" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(recorder.saves).toHaveLength(1);
    const { build } = recorder.saves[0];
    expect(build.pools).toEqual(spent.build.pools);
    expect(build.features).toEqual(spent.build.features.map(feature => feature.id === ambush.id ? { ...feature, poolIds: [] } : feature));
    expect(recorder.runs).toEqual([]);
  });

  test("Stop tracking on Combat Superiority sends the pool for its borrowers; after the server retires it no maneuver shows dice", async () => {
    const user = userEvent.setup();
    // The server's reconcile of the save (pcSheetService runs the same shared step), so the reader shows the authoritative reply.
    const saveBuild = (change: PcBuildChange, current: PcSheet) =>
      saveLocally(current, { ...change, build: detachRemovedClasses(current.build, change.build, current.entity) });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><FeaturesTab layout="wide" focus={{ featureId: provider.id }} /></PcCatalogAdapterContext.Provider>,
      { sheet: brakka, saveBuild },
    );
    await user.click(screen.getByRole("button", { name: "Edit feature" }));
    await user.click(within(screen.getByRole("group", { name: "Superiority Dice uses" })).getByRole("checkbox", { name: "Track uses" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const [sent] = recorder.saves;
    expect(sent.build.features.find(feature => feature.id === provider.id)?.poolIds).toEqual([]);
    expect(sent.build.pools).toEqual(brakka.build.pools);
    await user.click(await screen.findByRole("button", { name: /^Back/ }));
    expect(within(acquiredList()).queryAllByLabelText(/^Superiority Dice/)).toEqual([]);
    expect(within(acquiredList()).getByLabelText("Second Breath: 1 of 1 uses")).toBeVisible();
  });

  test.each([
    { feature: provider, consequence: /If you stop tracking here, Ambush and Trip Attack will also lose access to Superiority Dice/ },
    { feature: ambush, consequence: /Shared with Combat Superiority, Trip Attack.*stays theirs if you stop tracking/ },
  ])("Configure uses explains who keeps the dice when $feature.name stops tracking, and Cancel saves nothing", async ({ feature, consequence }) => {
    const user = userEvent.setup();
    const { recorder } = renderFeatures({ focus: { featureId: feature.id } }, brakka);
    await user.click(screen.getByRole("button", { name: "Configure uses" }));
    const form = screen.getByRole("form", { name: `Configure uses for ${feature.name}` });
    await user.click(within(form).getByRole("checkbox", { name: "Track uses" }));
    expect(within(form).getByText(consequence)).toBeVisible();
    await user.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(form).not.toBeInTheDocument();
    expect(recorder.saves).toEqual([]);
  });
});
