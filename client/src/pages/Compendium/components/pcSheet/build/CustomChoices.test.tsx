import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import type { PcBuildSave, PcClassId, PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin as tamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, reprojectSheet, withFinishedOrigin, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { reconfigurePool } from "../features/buildChanges.js";
import { openDecisions } from "./buildStatus.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";
import { outsideFeatureId, withStandardAnswers } from "./marks.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

/** Tamsin, Runeguard 3, with an Origin that has nothing left to choose: what these tests count is her levels' and her options' (D17). */
const runeguardTamsin = reprojectSheet(tamsin, { build: withFinishedOrigin(tamsin.build) });

let nextId = 3900;
const own = (sheet: PcSheet): PcSheet => reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: ++nextId } });
/** Tamsin, Runeguard 3, with level 4 granted. */
const ready = () => own(withGrantedLevel(runeguardTamsin, 4));

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

/** Applies a save's acquire requests the way the server's resolver does (`acquireAsServer`), then stores the build. */
function serverSave(options: PcCatalogOptionDetail[]) {
  const byId = new Map(options.map(option => [option.id, option]));
  return (change: PcBuildSave, current: PcSheet) => saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], byId) });
}

/** `save`: true applies the acquire as the server does; a function answers each save itself. */
function renderBuild(sheet: PcSheet = ready(), options: PcCatalogOptionDetail[] = runeguardCatalog(), save: boolean | RenderSheetOptions["saveBuild"] = false) {
  const catalog = createFakeCatalog({ options });
  const saveBuild = save === true ? serverSave(options) : save === false ? undefined : save;
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, {
    sheet, ...(saveBuild ? { saveBuild } : {}),
  });
}

type User = ReturnType<typeof userEvent.setup>;
async function openStop(user: User, level = 4) {
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  return within(await screen.findByRole("form", { name: `Level ${level}` }));
}
const runicSurgeKey = `${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runicSurge}`;

test.each([
  ["Fighter", "Second Wind", "second-wind", false],
  ["Fighter", "Second Wind", "second-wind", true],
  ["Monk", "Focus Points", "focus-points", true],
] as const)("%s can follow %s again with every feature link intact (resource %s, keyed %s)", async (name, label, key, keyed) => {
  const user = userEvent.setup();
  const { build } = ready();
  const resource = { ...runeguard.metadata.resources![0], label, key };
  const option = { ...runeguard, name, metadata: { ...runeguard.metadata, resources: [resource] } };
  const origin = { ...build.classes[0].origin, name };
  const scaled = { ...build.pools[0], label, source: origin, resourceKey: key };
  const pool = reconfigurePool(scaled, { capacity: 7, recovery: "long" });
  if (!keyed) delete pool.resourceKey;
  const feature = { ...runeWard, name: label };
  const options = [option, runeSight, feature, runicSurge];
  const sheet = reprojectSheet(ready(), { build: {
    ...build, classes: [{ ...build.classes[0], origin }], pools: [pool],
    features: [{ ...build.features[0], poolIds: [pool.id] }, { ...build.features[1], name: label, source: { ...build.features[1].source, name: label } }],
  } });
  let saved: PcSheet | undefined;
  const save = serverSave(options);
  renderBuild(sheet, options, (change, current) => {
    const outcome = save(change, current);
    if (outcome.kind === "ok") saved = outcome.sheet;
    return outcome;
  });
  await user.click(screen.getByRole("button", { name: /1 custom/ }));
  const list = within(screen.getByRole("region", { name: "Custom choices" }));
  expect(list.getByText(`${label}: a counter of your own`)).toBeVisible();
  await user.click(list.getByRole("button", { name: /^Follow the class again/ }));
  await user.click(within(screen.getByRole("dialog", { name: "Follow the class again" })).getByRole("button", { name: "Confirm" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(saved?.build.pools).toMatchObject([{ resourceKey: key, scaling: scaled.scaling }]);
  expect(saved?.build.features.map(row => row.poolIds)).toEqual([[saved?.build.pools[0].id], [saved?.build.pools[0].id]]);
  expect(screen.queryByRole("region", { name: "Custom choices" })).not.toBeInTheDocument();
});

describe("a rule set aside at a stop", () => {
  /** Tamsin with levels 1–4 recorded and a stored `ruleAside` note on Level 4's Runic Surge line (nothing writes one any more). */
  const leftOutSurge = () => {
    const { build } = runeguardTamsin;
    const base = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], level: 4 }],
        levels: [1, 2, 3, 4].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
      },
    });
    return reprojectSheet(base, { build: { ...base.build, customNotes: [{ decision: `level:4:line:${runicSurgeKey}`, kind: "ruleAside" as const, label: "Runic Surge set aside" }] } });
  };

  test("O2: a stored ruleAside note still lists as Left out and counts custom, not open; Reset to standard adds the line and drops the note; cancelling sends nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(leftOutSurge());
    await user.click(await screen.findByRole("button", { name: /custom/ }));

    const list = await screen.findByRole("region", { name: "Custom choices" });
    expect(within(list).getByText(/Runic Surge set aside/)).toBeVisible();
    expect(within(list).getByText("Left out")).toBeVisible();
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    const question = within(await screen.findByRole("dialog", { name: "Reset to standard" }));
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(recorder.saves).toHaveLength(0);

    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Reset to standard" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [back] = recorder.saves;
    expect(back.acquire).toEqual([{ optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId, keys: [runicSurgeKey] }]);
    expect(back.build.customNotes).toBeUndefined();
  });

  test("an answer typed as a total is stored with a typedValue note on hp, and Derive restores the sum of the records", async () => {
    const user = userEvent.setup();
    // Levels 1–3 with recorded hit points, so the sum is derivable: 3 levels of (6 + 0 CON).
    const sheet = ready();
    const built = reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })) } });
    const { recorder } = renderBuild(built);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ hp: 40 });
    // The total is the whole maximum, said explicitly (catalog-vitals D1).
    expect(recorder.saves[0].typedMaximum).toBe(true);
    expect(recorder.saves[0].build.customNotes).toEqual([{ decision: "hp", kind: "typedValue", label: expect.stringContaining("40") }]);
    // The new record has hit points of its own, so every level has one and the sum can be derived.
    expect(recorder.saves[0].build.levels?.at(-1)?.hp?.method).toBe("manual");

    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Derive\b/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Derive maximum hit points" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].build.customNotes).toBeUndefined();
    expect(recorder.saves[1].entity?.hp).toEqual(expect.any(Number));
  });

  test("a typed total holds the owed catalog HP bonus, so the level's record leaves it out (catalog-vitals D1)", async () => {
    const recorded = async (sheet: PcSheet) => {
      const user = userEvent.setup();
      const { recorder, unmount } = renderBuild(sheet);
      const stop = await openStop(user);
      await user.click(stop.getByRole("button", { name: "Hit points" }));
      await user.click(stop.getByRole("radio", { name: "Type a total" }));
      await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
      await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      unmount();
      return recorder.saves[0];
    };
    const sheet = ready();
    const levels = [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] }));
    const plain = await recorded(reprojectSheet(sheet, { build: { ...sheet.build, levels } }));
    // A species worth +1 per level, its 3 already inside the maximum, and a Tough worth +2 per level never credited: at
    // level 4 the bonus is 4 + 8 = 12 and 12 − 3 = 9 is owed, which the typed 40 holds.
    const tough: PcFeature = {
      id: "feature-tough" as PcFeatureId, name: "Tough", category: "feat", choices: [], paragraphs: [],
      source: { name: "Tough", applied: ["effect.hp=level:2"] },
    };
    const marked = await recorded(reprojectSheet(sheet, { build: {
      ...sheet.build, levels, hpCredit: 3, species: { name: "Dwarf", choices: [], applied: ["effect.hp=level:1"] },
      features: [...sheet.build.features, tough],
    } }));
    expect(marked.entity).toEqual(plain.entity);
    expect(marked.typedMaximum).toBe(true);
    expect(marked.build.levels?.at(-1)?.hp).toEqual({ method: "manual", value: plain.build.levels!.at(-1)!.hp!.value - 9 });
  });

  test("a way back's dialog opens without console errors, and closing it returns focus to the mark's row, or the heading when it is gone", async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sheet = ready();
    const built = reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })) } });
    renderBuild(built);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    const derive = within(list).getByRole("button", { name: /^Derive\b/ });
    await user.click(derive);
    const dialog = await screen.findByRole("dialog", { name: "Derive maximum hit points" });
    expect(errors).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(within(list).getByRole("button", { name: /^Derive\b/ })).toHaveFocus());
    await user.click(within(list).getByRole("button", { name: /^Derive\b/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Derive maximum hit points" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Custom choices" })).not.toBeInTheDocument());
    // 09-U9: the last mark is gone with its list, so focus goes to the open stop's heading, not the page.
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector("[data-stop-heading]")));
    errors.mockRestore();
  });

  test("on a wide layout the list sits in the rail below Details", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild(reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })) } }));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    const details = screen.getAllByRole("navigation").find(nav => nav.textContent?.includes("Details")) ?? screen.getByRole("navigation", { name: /Details/ });
    expect(details.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("Derive is not offered while a level has no recorded hit points", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    const { recorder } = renderBuild(reprojectSheet(sheet, { build: {
      ...sheet.build, levels: sheet.build.levels!.map(row => row.level === 1 ? { ...row, hp: undefined } : row),
    } }));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    expect(within(list).queryByRole("button", { name: /^Derive\b/ })).not.toBeInTheDocument();
    expect(within(list).getByText(/record hit points/i)).toBeVisible();
  });
});

const LUCKY = 301;
const talentSurge: PcCatalogOptionDetail = {
  ...runicSurge,
  choices: [{ kind: "feat", key: "talent", label: "Rune talent", count: 1, filter: { families: ["T"] } }],
};
const lucky: PcCatalogOptionDetail = {
  id: LUCKY, kind: "feat", name: "Lucky", source: "XPHB", origin: "imported", edition: "2024", families: ["O"], revision: 1,
  sections: [{ text: "Lucky: you have luck points." }], metadata: {}, choices: [], references: [],
};
const KNACK = 302;
/** A rune talent: in the list of a choice filtered to family T. */
const knack: PcCatalogOptionDetail = { ...lucky, id: KNACK, name: "Rune Knack", source: "IRONVALE", origin: "homebrew", families: ["T"], sections: [{ text: "Rune Knack." }] };
const GRAPPLER = 303;
/** A general feat: outside an origin (O) or talent (T) list. */
const grappler: PcCatalogOptionDetail = { ...lucky, id: GRAPPLER, name: "Grappler", families: ["G"], sections: [{ text: "Grappler." }] };

describe("a choice answered from outside its list", () => {
  test("Pick another feat, under the choice's chooser, acquires the feat as its own feature, leaves the choice unanswered and stores an outsideList note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), [runeguard, runeSight, runeWard, talentSurge, lucky]);
    const stop = await openStop(user);
    await user.click(await stop.findByRole("button", { name: "Rune talent" }));
    const panel = within(stop.getByRole("region", { name: "Rune talent" }));
    await user.click(panel.getByRole("button", { name: "Pick another feat…" }));
    const picker = within(await stop.findByRole("region", { name: /^Pick another feat/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    expect(stop.getByRole("button", { name: "Rune talent" })).toHaveAccessibleDescription("Done Lucky (outside the list)");

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const taken = save.build.features.find(feature => feature.source.catalogId === LUCKY);
    expect(taken).toMatchObject({ name: "Lucky", category: "feat", acquiredAtLevel: 4 });
    // A feat with no plan lines of its own needs no request: the feature in the build is the acquisition.
    expect(save.acquire?.some(request => request.optionId === LUCKY) ?? false).toBe(false);
    const talent = save.build.customNotes?.find(note => note.kind === "outsideList");
    expect(talent).toMatchObject({ decision: expect.stringContaining(":choice.talent"), label: expect.stringContaining("Lucky") });
    expect(save.build.customNotes).toHaveLength(1);
    // The choice itself has no answer: the sent acquire for Runeguard carries no selections.
    expect(save.acquire?.find(request => request.optionId === RUNE_IDS.runeguard)?.selections).toBeUndefined();
  });
});

describe("a class that is not in the Compendium", () => {
  /** Tamsin whose class and Rune Sight were typed by hand, with no records. */
  const typedClass = () => {
    const { build } = runeguardTamsin;
    const typed = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], origin: { name: "Runeguard" } }],
        features: [{ ...build.features[0], source: { name: "Rune Sight" } }],
        pools: [], spellSources: [],
      },
    });
    return typed;
  };

  test("it is a mark with a way to link it; the plan offers what the character lacks and leaves a same-named hand-typed feature unticked", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(typedClass());
    await user.click(screen.getByRole("button", { name: /custom/ }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    expect(within(list).getByText(/Class: Runeguard \(typed\)/)).toBeVisible();

    await user.click(within(list).getByRole("button", { name: /^Link to a Compendium entry/ }));
    const picker = within(await screen.findByRole("dialog", { name: "Link class to the Compendium" }));
    await user.click(await picker.findByRole("option", { name: /^Runeguard\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Runeguard" }));

    const plan = within(await screen.findByRole("dialog", { name: "Link class to the Compendium" }));
    // The unticked line opens the tick list by itself.
    expect(await plan.findByRole("checkbox", { name: /Rune Sight/ })).not.toBeChecked();
    expect(plan.getByRole("checkbox", { name: /Rune Ward/ })).toBeChecked();
    await user.click(plan.getByRole("button", { name: "Link and confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    expect(save.build.classes[0].origin).toMatchObject({ catalogId: RUNE_IDS.runeguard });
    const keys = save.acquire?.flatMap(request => request.keys) ?? [];
    expect(keys).toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`);
    expect(keys).not.toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeSight}`);
    // The typed Rune Sight stays: nothing is held twice.
    expect(save.build.features.map(feature => feature.name)).toContain("Rune Sight");
  });
});

describe("a typed class takes a level by hand", () => {
  test("its Level stop asks for the hit points and names what the level gives, saved with the level", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const typed = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, classes: [{ ...build.classes[0], origin: { name: "Homebrew Knight" } }], features: [], pools: [], spellSources: [] },
    });
    const { recorder } = renderBuild(reprojectSheet(typed, { play: { ...typed.play, grantedLevel: 4 } }));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "What this level gives" }));
    expect(stop.getByText(/not in the Compendium, so nothing is added for you/)).toBeVisible();
    await user.selectOptions(stop.getByRole("combobox", { name: "Spellcasting" }), "full");
    await user.selectOptions(stop.getByRole("combobox", { name: "Ability" }), "int");
    await user.type(stop.getByRole("textbox", { name: "Feature this level gives" }), "Extra Attack");
    await user.click(stop.getByRole("button", { name: "Add what this level gives you" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Roll" }));
    await user.type(stop.getByRole("spinbutton", { name: /Hit points rolled/ }), "7");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.classes[0].rules?.spellcasting).toMatchObject({ ability: "int", progression: "full" });
    expect(save.build.features).toEqual([expect.objectContaining({ name: "Extra Attack", acquiredAtLevel: 4, category: "class" })]);
    expect(save.build.levels?.at(-1)).toMatchObject({ level: 4, hp: { method: "manual", value: 7 } });
    expect(save.acquire).toBeUndefined();
  });
});

describe("a decision left open at a finished stop", () => {
  test("O2: a blank decision of a finished stop reads Not chosen and offers no way to set it aside", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    // Tamsin never took Rune Ward (level 3), so it is an open decision of Level 3.
    const missing = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, features: build.features.filter(feature => feature.source.catalogId !== RUNE_IDS.runeWard) },
    });
    renderBuild(missing);
    await user.click(screen.getByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 3/ }));
    expect(stop.queryByRole("button", { name: /aside|Set this rule aside/ })).not.toBeInTheDocument();
    expect(stop.getAllByText("Not chosen").length).toBeGreaterThan(0);
  });
});

describe("two classes that each lack a subclass on different stops (X37)", () => {
  test("each class gets its own subclass row", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const second = { ...build.classes[0], id: "runeguard-two" as typeof RUNE_IDS.classId };
    const sheet = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, classes: [build.classes[0], second], levels: [...build.levels!, ...build.levels!.map(row => ({ ...row, level: row.level + 3, classId: second.id }))] },
    });
    const withEntry = { ...runeguard, metadata: { ...runeguard.metadata, subclassEntryLevel: 3 } };
    renderBuild(sheet, [withEntry, runeSight, runeWard, runicSurge]);
    await user.click(screen.getByRole("button", { name: /open/ }));
    for (const level of [3, 6]) {
      await user.click(screen.getByRole("button", { name: `Level ${level}` }));
      const stop = within(await screen.findByRole("form", { name: `Finished Level ${level}` }));
      expect(stop.getAllByRole("listitem", { name: /^Subclass/ })).toHaveLength(1);
    }
  });
});

// ─── Work item 6: a feat at an Ability Score Improvement level ────────────────────────────────────

const ASI = { feature: 215, feat: 302, other: 303 } as const;
const identityOf = ({ id, kind, name, source, origin }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin });
const asiFeat: PcCatalogOptionDetail = {
  id: ASI.feat, kind: "feat", name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew", revision: 1, families: ["G"],
  sections: [{ text: "Increase one ability score by 2." }], metadata: {}, references: [],
  choices: [{ kind: "ability", key: "scores", label: "Ability scores", count: 1, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] }],
};
const otherFeat: PcCatalogOptionDetail = { ...asiFeat, id: ASI.other, name: "Tough", choices: [], sections: [{ text: "Tough: more hit points." }] };
/** The class feature at level 4 only mentions the feat in its text. */
const asiFeature: PcCatalogOptionDetail = {
  id: ASI.feature, kind: "classFeature", name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew", level: 4, revision: 1,
  sections: [{ text: "You gain the Ability Score Improvement feat." }], metadata: {}, choices: [],
  references: [{ relation: "mention", option: identityOf(asiFeat) }],
};
const asiClass: PcCatalogOptionDetail = {
  ...runeguard,
  references: [
    { relation: "progression", option: identityOf(runeSight), level: 1 },
    { relation: "progression", option: identityOf(runeWard), level: 3 },
    { relation: "progression", option: identityOf(asiFeature), level: 4 },
  ],
};
const asiCatalog = [asiClass, runeSight, runeWard, asiFeature, asiFeat, otherFeat];

describe("a feat at an Ability Score Improvement level", () => {
  test("the stop asks Choose a feat with the feat preselected; Confirm saves it at that level with its answers and no second entry", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);

    const row = stop.getByRole("button", { name: "Choose a feat" });
    expect(row).toHaveAccessibleDescription(/Ability Score Improvement/);
    // The feat's own choice is a row after the feat's.
    await user.click(await stop.findByRole("button", { name: "Ability scores" }));
    await user.click(await stop.findByRole("button", { name: /^Strength/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    const taken = save.build.features.filter(feature => feature.name === "Ability Score Improvement");
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ category: "feat", acquiredAtLevel: 4 });
    expect(save.acquire?.flatMap(request => request.keys)).not.toContain(`${RUNE_IDS.runeguard}:feature:${ASI.feature}`);
    const request = save.acquire?.find(entry => entry.optionId === ASI.feat);
    expect(request).toMatchObject({ featureId: taken[0].id });
    expect(request?.selections).toBeDefined();
    expect(save.build.customNotes).toBeUndefined();
  });

  test("a different feat can be picked, and the decision can be skipped without a mark", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    // The decision's workspace and the chooser inside it carry the same name; the chooser is the inner one.
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await user.click(await picker.findByRole("option", { name: /^Tough\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Tough" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.features.map(feature => feature.name)).toContain("Tough");
    expect(recorder.saves[0].build.features.map(feature => feature.name)).not.toContain("Ability Score Improvement");
  });

  test("O2: the feat chooser has no set-aside control", async () => {
    const user = userEvent.setup();
    renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await picker.findByRole("option", { name: /^Tough\b/ });
    expect(picker.queryByRole("button", { name: "Set this rule aside" })).not.toBeInTheDocument();
  });

  test("the feat decision has no skip or aside state: the Ability Score Improvement stands, and confirming writes no note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);
    const row = within(stop.getByRole("listitem", { name: "Choose a feat" }));
    expect(row.getAllByText("Ability Score Improvement").length).toBeGreaterThan(0);
    expect(row.queryByRole("button", { name: /Skip|aside/ })).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toBeUndefined();
  });
});

describe("a feat skipped at an Ability Score Improvement level is still a feat decision later (09-R2)", () => {
  const skipped = () => {
    const { build } = runeguardTamsin;
    return reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], level: 4 }],
        levels: [1, 2, 3, 4].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
      },
    });
  };

  test("Reset to standard on a set-aside ASI note removes the note only and leaves Choose a feat open; the class feature is never acquired directly", async () => {
    const user = userEvent.setup();
    const base = skipped();
    const sheet = reprojectSheet(base, { build: { ...base.build, customNotes: [
      { decision: `level:4:line:${RUNE_IDS.runeguard}:feature:${ASI.feature}`, kind: "ruleAside" as const, label: "Ability Score Improvement set aside" },
    ] } });
    const { recorder } = renderBuild(sheet, asiCatalog);
    await user.click(await screen.findByRole("button", { name: /custom/ }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toBeUndefined();
    expect(recorder.saves[0].acquire).toBeUndefined();
    await user.click(await screen.findByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    expect(await stop.findByRole("button", { name: "Choose a feat" })).toBeVisible();
  });

  test("the finished stop answers the line with Choose a feat: the feat is its own feature at that level and the scores are asked", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(skipped(), asiCatalog);
    await user.click(await screen.findByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    await user.click(stop.getByRole("button", { name: "Choose a feat" }));
    // The feat's own choice is a row after the feat's.
    await user.click(await stop.findByRole("button", { name: "Ability scores" }));
    await user.click(await stop.findByRole("button", { name: /^Strength/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.features.filter(feature => feature.category === "feat").map(feature => [feature.id, feature.name, feature.acquiredAtLevel]))
      .toEqual([["feature-feat-at-level-4", "Ability Score Improvement", 4]]);
    expect(save.acquire?.flatMap(request => request.keys) ?? []).not.toContain(`${RUNE_IDS.runeguard}:feature:${ASI.feature}`);
    expect(save.acquire?.flatMap(request => request.keys).some(key => key.includes("choice.scores"))).toBe(true);
  });
});

// ─── p4d-R1: what a pick made at a stop gives is taken by default; a typed twin waits for a tick ──────

const DURABLE = 304;
/** A feat with a fixed increase, as the converter writes Durable's CON +1. */
const durable: PcCatalogOptionDetail = { ...otherFeat, id: DURABLE, name: "Durable", sections: [{ text: "Durable: hardier." }], metadata: { abilityIncreases: [{ ability: "con", amount: 1 }] } };
const durableKey = `${DURABLE}:abilityIncrease:fixed.con`;
const keysOf = (save: PcBuildSave | undefined) => save?.acquire?.flatMap(request => request.keys) ?? [];

/** Levels the character to 5 and confirms: a feat held with its increase marked sends it no more. */
async function confirmLevelFive(user: User, recorder: { saves: PcBuildSave[] }, saved: number) {
  // Build stays open after a save: the track's Level 5 is the next stop.
  await user.click(await screen.findByRole("button", { name: /^Level 5/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 5" }));
  await user.click(stop.getByRole("button", { name: "Confirm Level 5" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(saved + 1));
  return recorder.saves[saved];
}

describe("a feat's fixed ability increase picked at a stop (p4d-R1)", () => {
  test("at the Level stop it is taken without a tick, listed in the summary, sent once, and not sent again at the next level", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(own(withGrantedLevel(runeguardTamsin, 5)), [...asiCatalog, durable], true);
    const stop = await openStop(user);
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await user.click(await picker.findByRole("option", { name: /^Durable\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Durable" }));
    // No tick box for it: what the feat gives is taken.
    expect(stop.queryByRole("checkbox", { name: /CON/ })).not.toBeInTheDocument();
    const summary = await stop.findByText(/^What this level adds · .*1 ability increase/);
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("CON +1")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.find(request => request.optionId === DURABLE)?.keys).toContain(durableKey);

    const next = await confirmLevelFive(user, recorder, 1);
    expect(keysOf(next)).not.toContain(durableKey);
  });

  test("at a finished stop the feat taken there gives its increase by default, says so in the summary, and it is not sent again", async () => {
    const user = userEvent.setup();
    const durableAsi = { ...asiFeat, choices: [], metadata: { abilityIncreases: [{ ability: "con", amount: 1 }] } };
    const catalog = [asiClass, runeSight, runeWard, asiFeature, durableAsi];
    const { build } = runeguardTamsin;
    const sheet = own(withGrantedLevel(reprojectSheet(runeguardTamsin, { build: {
      ...build,
      classes: [{ ...build.classes[0], level: 4 }],
      levels: [1, 2, 3, 4].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
    } }), 5));
    const { recorder } = renderBuild(sheet, catalog, true);
    await user.click(await screen.findByRole("button", { name: /open/ }));
    await user.click(await screen.findByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    await user.click(stop.getByRole("button", { name: "Choose a feat" }));
    const summary = await stop.findByText(/answers here add .*1 ability increase/);
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("CON +1")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(keysOf(recorder.saves[0])).toContain(`${ASI.feat}:abilityIncrease:fixed.con`);

    const next = await confirmLevelFive(user, recorder, 1);
    expect(keysOf(next)).not.toContain(`${ASI.feat}:abilityIncrease:fixed.con`);
  });
});

describe("a Compendium feature named like one the player typed (p4d-R1)", () => {
  const typedSurge = () => {
    const base = ready();
    return reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, {
      id: "feature-typed-surge" as PcFeatureId, name: "Runic Surge", source: { name: "Runic Surge" }, category: "class" as const, choices: [], paragraphs: [],
    }] } });
  };

  test("is a tick row after the class's rows, off by default: Confirm keeps the typed one and adds nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(typedSurge());
    const stop = await openStop(user);
    const tick = stop.getByRole("checkbox", { name: "Replace your typed Runic Surge with the Compendium's" });
    expect(tick).not.toBeChecked();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(keysOf(recorder.saves[0])).not.toContain(runicSurgeKey);
    expect(recorder.saves[0].build.features.filter(feature => feature.name === "Runic Surge")).toEqual([expect.objectContaining({ id: "feature-typed-surge" })]);
  });

  test("ticked, the Compendium's is acquired and the typed one goes in the same save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(typedSurge());
    const stop = await openStop(user);
    await user.click(stop.getByRole("checkbox", { name: "Replace your typed Runic Surge with the Compendium's" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(keysOf(recorder.saves[0])).toContain(runicSurgeKey);
    expect(recorder.saves[0].build.features.some(feature => feature.id === "feature-typed-surge")).toBe(false);
  });
});

describe("a line a save was refused for (L4)", () => {
  test("can be left out, and the next Confirm sends the rest without it", async () => {
    const user = userEvent.setup();
    const save: RenderSheetOptions["saveBuild"] = (change, current) => {
      const at = (change.acquire ?? []).findIndex(request => request.keys.includes(runicSurgeKey));
      if (at < 0) return saveLocally(current, change);
      return { kind: "invalid", issues: [{ path: `acquire.${at}.keys.${change.acquire![at].keys.indexOf(runicSurgeKey)}`, message: "It was removed." }] };
    };
    const { recorder } = renderBuild(ready(), runeguardCatalog(), save);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(await stop.findByText(/Runic Surge: It was removed\./)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Leave out Runic Surge" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(keysOf(recorder.saves[1])).not.toContain(runicSurgeKey);
    expect(recorder.saves[1].build.levels?.at(-1)).toMatchObject({ level: 4 });
  });
});

describe("a held species' open choice at the Origin stop (09-R3)", () => {
  const skillfolk: PcCatalogOptionDetail = {
    id: 82, kind: "species", name: "Skillfolk", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], references: [],
    metadata: { sizes: ["Small"] },
    choices: [{ kind: "skill", key: "craft", label: "Species skill", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] }],
  };

  test("O2: the choice is only answered or left open at Origin: no set-aside control", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...runeguardTamsin.build, species: { name: "Skillfolk", catalogId: 82, catalogRevision: 1, choices: [] } },
    });
    renderBuild(sheet, [...runeguardCatalog(), skillfolk]);
    await user.click(await screen.findByRole("button", { name: /open/ }));
    await user.click(await screen.findByRole("button", { name: /^Origin/ }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    // O9: the choice is a row of its own, its panel the chooser.
    await user.click(await stop.findByRole("button", { name: "Species skill" }));
    expect(within(stop.getByRole("region", { name: "Species skill" })).getByRole("button", { name: /^Arcana/ })).toBeVisible();
    expect(stop.queryByRole("button", { name: /aside/ })).not.toBeInTheDocument();
  });

  test("its row asks only what is open: a choice left out by a stored note beside it is not asked again", async () => {
    const user = userEvent.setup();
    const twofold: PcCatalogOptionDetail = {
      ...skillfolk, id: 84, name: "Twofold",
      choices: [...skillfolk.choices, { kind: "feat", key: "gift", label: "Species feat", count: 1, filter: { families: ["O"] } }],
    };
    const sheet = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...runeguardTamsin.build, species: { name: "Twofold", catalogId: 84, catalogRevision: 1, choices: [] },
        customNotes: [{ decision: "origin:line:84:feature:choice.gift", kind: "ruleAside", label: "Species feat set aside" }],
      },
    });
    renderBuild(sheet, [...runeguardCatalog(), twofold, lucky]);
    await user.click(await screen.findByRole("button", { name: /open/ }));
    await user.click(await screen.findByRole("button", { name: /^Origin/ }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(await stop.findByRole("button", { name: "Species skill" }));
    expect(stop.getByRole("button", { name: /^Arcana/ })).toBeInTheDocument();
    expect(stop.queryByRole("button", { name: "Species feat" })).not.toBeInTheDocument();
    expect(stop.queryByRole("checkbox", { name: "Lucky" })).not.toBeInTheDocument();
  });
});

describe("the way back from a species' feat choice answered outside its list (09-U1, 09-U10, 09-R9, Origin)", () => {
  const versa: PcCatalogOptionDetail = {
    id: 83, kind: "species", name: "Versa", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], references: [],
    metadata: { sizes: ["Small"] }, choices: [{ kind: "feat", key: "versatile", label: "Choose a feat", count: 1, filter: { families: ["O"] } }],
  };
  const versaOptions = [...runeguardCatalog(), versa, lucky, grappler];
  const decision = "origin:line:83:feature:choice.versatile";
  const holdsVersa = () => reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, templateId: ++nextId },
    build: { ...runeguardTamsin.build, species: { name: "Versa", catalogId: 83, catalogRevision: 1, choices: [] } },
  });

  /** Picks Grappler outside Versa's list at Origin and confirms: the first save. */
  async function pickOutside(user: User) {
    await user.click(await screen.findByRole("button", { name: /open/ }));
    await user.click(await screen.findByRole("button", { name: /^Origin/ }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(await stop.findByRole("button", { name: "Choose a feat" }));
    await user.click(await stop.findByRole("button", { name: "Pick outside this list for Choose a feat" }));
    const picker = within(await screen.findByRole("dialog", { name: /^Pick outside this list/ }));
    await user.click(await picker.findByRole("option", { name: /^Grappler\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Grappler" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  }
  /** "Reset to standard" from the Custom choices list, then the reopened row of the Origin stop. */
  async function backToPath(user: User) {
    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for Choose a feat/ }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    // The standard chooser sits where an open choice of a held species does: its own row.
    await user.click(await stop.findByRole("button", { name: "Choose a feat" }));
    return stop;
  }

  test("after the real pick and save, Reset to standard shows the standard feat picker; one save holds the standard feat and drops the note and the outside feat", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(holdsVersa(), versaOptions);
    await pickOutside(user);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toEqual([{ decision, kind: "outsideList", label: expect.stringContaining("Grappler") }]);
    expect(recorder.saves[0].build.features.some(feature => feature.source.catalogId === GRAPPLER)).toBe(true);

    const stop = await backToPath(user);
    expect(recorder.saves).toHaveLength(1);
    // 09-U10: the standard chooser of that choice, the one an open choice gets.
    await user.click(await stop.findByRole("checkbox", { name: "Lucky" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));

    const standard = recorder.saves[1];
    expect(standard.acquire).toEqual([expect.objectContaining({
      optionId: 83, selections: [expect.objectContaining({ key: "versatile", selections: [expect.objectContaining({ catalogId: LUCKY })] })],
    })]);
    expect(standard.build.customNotes).toBeUndefined();
    // 09-R9: the standard answer replaces the outside one.
    expect(standard.build.features.some(feature => feature.source.catalogId === GRAPPLER)).toBe(false);
  });

  test("p4e-R6: a background's feat choice answered outside its list before can be reset: one save holds the standard feat and drops the note and the outside feat", async () => {
    const user = userEvent.setup();
    const versed: PcCatalogOptionDetail = { ...versa, id: 85, kind: "background", name: "Versed", metadata: {} };
    const noted = "origin:line:85:feature:choice.versatile";
    const outside: PcFeature = { id: outsideFeatureId(noted), name: "Grappler", source: { name: "Grappler", catalogId: GRAPPLER }, category: "feat", choices: [], paragraphs: [] };
    const sheet = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...runeguardTamsin.build, background: { name: "Versed", catalogId: 85, catalogRevision: 1, choices: [] }, features: [...runeguardTamsin.build.features, outside],
        customNotes: [{ decision: noted, kind: "outsideList", label: "Choose a feat: Grappler (outside the list)" }],
      },
    });
    const { recorder } = renderBuild(sheet, [...runeguardCatalog(), versed, lucky, grappler]);
    await user.click(await screen.findByRole("button", { name: /custom/ }));
    const stop = await backToPath(user);
    await user.click(await stop.findByRole("checkbox", { name: "Lucky" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [standard] = recorder.saves;
    expect(standard.build.customNotes).toBeUndefined();
    expect(standard.build.features.some(feature => feature.source.catalogId === GRAPPLER)).toBe(false);
  });

  test("picking outside a second time replaces the saved Origin feat in one save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(holdsVersa(), versaOptions);
    await pickOutside(user);
    const stop = await backToPath(user);
    await user.click(await stop.findByRole("button", { name: "Pick outside this list for Choose a feat" }));
    const picker = within(await screen.findByRole("dialog", { name: /^Pick outside this list/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    const saved = recorder.saves[1].build;
    expect(saved.features.filter(row => row.id === outsideFeatureId(decision))).toMatchObject([{ name: "Lucky" }]);
    expect(saved.customNotes).toMatchObject([{ decision, label: expect.stringContaining("Lucky") }]);
  });

  test("cancelling the reopened chooser sends nothing and keeps the mark", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(holdsVersa(), versaOptions);
    await pickOutside(user);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const stop = await backToPath(user);
    expect(await stop.findByRole("checkbox", { name: "Lucky" })).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Clear answers" }));
    expect(recorder.saves).toHaveLength(1);
    const list = await screen.findByRole("region", { name: "Custom choices" });
    expect(within(list).getByText(/Grappler \(outside the list\)/)).toBeVisible();
  });

  test("a note written before the outside feat was named after it: the standard save drops the note and keeps the feat it cannot identify", async () => {
    const user = userEvent.setup();
    const sheet = holdsVersa();
    const legacy = reprojectSheet(sheet, {
      build: {
        ...sheet.build,
        features: [...sheet.build.features, {
          id: "feature-1234" as typeof sheet.build.features[number]["id"], name: "Grappler", category: "feat" as const, choices: [], paragraphs: [],
          source: { name: "Grappler", book: "XPHB", catalogId: GRAPPLER, catalogRevision: 1 },
        }],
        customNotes: [{ decision, kind: "outsideList" as const, label: "Choose a feat: Grappler (outside the list)" }],
      },
    });
    const { recorder } = renderBuild(legacy, versaOptions);
    await user.click(await screen.findByRole("button", { name: /custom/ }));
    const stop = await backToPath(user);
    await user.click(await stop.findByRole("checkbox", { name: "Lucky" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toBeUndefined();
    expect(recorder.saves[0].build.features.some(feature => feature.id === "feature-1234")).toBe(true);
  });
});

// ─── Work item 7: a class's typed choices are asked ──────────────────────────────────────────────

describe("a class's typed choice", () => {
  const toolClass: PcCatalogOptionDetail = {
    ...runeguard,
    choices: [{ kind: "manual", key: "tool", label: "Artisan's tool", text: "Any artisan's tool" }],
  };
  const holder = () => reprojectSheet(runeguardTamsin, { entity: { ...runeguardTamsin.entity, templateId: ++nextId } });

  test("is open at the stop that holds the class, answered by typing, saved on the origin and then no longer open", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(holder(), [toolClass, runeSight, runeWard, runicSurge]);
    await user.click(screen.getByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 1/ }));
    const row = stop.getAllByRole("button", { name: /Artisan's tool/ })[0];
    await user.click(row);
    await user.type(await stop.findByRole("textbox"), "Smith's tools");
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    expect(save.build.classes[0].origin.applied).toEqual(["choice.tool.Smith's tools"]);
    // The typed answer stays on the origin: the server is asked for nothing.
    expect(save.acquire).toBeUndefined();
    await waitFor(() => expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument());
  });
});

// ─── Fix pass 1 (09-R1): Reset to standard for a choice ────────────────────────────────────────────────

describe("the way back from a class's own feat choice answered outside its list (09-U1, 09-R9)", () => {
  const classTalent = { ...runeguard, choices: [{ kind: "feat" as const, key: "talent", label: "Class talent", count: 1, level: 4, filter: { families: ["T"] } }] };

  /** Picks Lucky outside the class talent list at the Level 4 stop and confirms: the first save. */
  async function pickOutside(user: User) {
    const stop = await openStop(user);
    await user.click(await stop.findByRole("button", { name: "Class talent" }));
    await user.click(stop.getByRole("button", { name: "Pick another feat…" }));
    const picker = within(await stop.findByRole("region", { name: /^Pick another feat/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
  }
  /** "Reset to standard" from the Custom choices list, then the reopened row of the finished Level 4 stop. */
  async function backToPath(user: User) {
    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    const finished = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    await user.click((await finished.findAllByRole("button", { name: /Class talent/ }))[0]);
    return finished;
  }

  test.each([undefined, 3])("Rune Ward's outside pick follows its rendered stop through a move and Undo (choice level %s)", level => {
    const sheet = ready();
    const { build } = sheet;
    const ward = { ...runeWard, choices: [{ ...classTalent.choices[0], level }] };
    const options = new Map([runeguard, runeSight, ward, runicSurge, lucky].map(row => [row.id, row]));
    const bard = "bard" as PcClassId;
    const decision = `level:4:line:${ward.id}:feature:choice.talent`;
    const pick: PcFeature = { id: outsideFeatureId(decision), name: lucky.name, source: { name: lucky.name, catalogId: LUCKY },
      category: "feat", choices: [], paragraphs: [], acquiredAtLevel: 4 };
    const before = {
      ...build, classes: [...build.classes, { id: bard, origin: { name: "Bard" }, level: 1, hitDie: 8 as const }],
      levels: [RUNE_IDS.classId, bard, RUNE_IDS.classId, RUNE_IDS.classId].map((classId, i) => ({ classId, level: i + 1, spells: [] })),
      features: [build.features[0], { ...build.features[1], classId: RUNE_IDS.classId, acquiredAtLevel: 4 }, pick],
      customNotes: [{ decision, kind: "outsideList" as const, label: "Class talent: Lucky (outside the list)" }],
    };
    const moved = resolveChangePlan({ ...sheet, build: before }, { kind: "class", level: 2, toClassId: RUNE_IDS.classId }, options);
    const undo = resolveChangePlan({ ...sheet, build: moved.build }, { kind: "removeLevels", fromLevel: 4 }, options);
    // An unlevelled choice stays at the feature's acquisition stop until Undo removes that stop.
    for (const [plan, stop] of [[moved, level ? "level:3" : "level:4"], [undo, "level:3"]] as const) {
      const found = openDecisions(plan.build, sheet.entity, { options, failed: new Set() });
      expect(found.setAside).toMatchObject([{ stop, label: "Class talent" }]);
      expect(found.decisions.some(row => row.label === "Class talent")).toBe(false);
      expect(plan.removes.some(row => row.label === "Lucky")).toBe(false);
      expect(plan.build.features.some(row => row.source.catalogId === LUCKY)).toBe(true);
      const reset = withStandardAnswers(plan.build, new Set([found.setAside[0].key]));
      expect(reset.customNotes).toBeUndefined();
      expect(reset.features.some(row => row.source.catalogId === LUCKY)).toBe(false);
    }
  });

  test("after moving the earlier Runeguard level, Reset on Level 4 replaces the still-earned level-two outside pick", async () => {
    const user = userEvent.setup();
    const option = { ...runeguard, choices: [{ ...classTalent.choices[0], level: 2 }] };
    const options = [option, runeSight, runeWard, runicSurge, lucky, knack];
    const catalog = { options: new Map(options.map(row => [row.id, row])), failed: new Set<number>() };
    const sheet = ready();
    const { build } = sheet;
    const bard = "bard" as PcClassId;
    const decision = `level:2:line:${option.id}:feature:choice.talent`;
    const pick: PcFeature = { id: outsideFeatureId(decision), name: lucky.name, source: { name: lucky.name, catalogId: LUCKY },
      category: "feat", choices: [], paragraphs: [], acquiredAtLevel: 2 };
    const before = {
      ...build, classes: [...build.classes, { id: bard, origin: { name: "Bard", book: "IRONVALE" }, level: 1, hitDie: 8 as const }],
      levels: [RUNE_IDS.classId, RUNE_IDS.classId, bard, RUNE_IDS.classId].map((classId, i) => ({ classId, level: i + 1, spells: [] })),
      features: [{ ...build.features[0], classId: RUNE_IDS.classId }, { ...build.features[1], classId: RUNE_IDS.classId }, pick],
      playChoices: { actions: { [pick.id]: false } },
      featurePlacements: [{ key: pick.id, hidden: true, level: 1 }],
      customNotes: [{ decision, kind: "outsideList" as const, label: "Class talent: Lucky (outside the list)" }],
    };
    const original = renderBuild(reprojectSheet(sheet, { build: before }), options);
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(screen.getByRole("button", { name: "Level 2" }));
    await user.click(screen.getByRole("button", { name: "Change class…" }));
    await user.click(screen.getByRole("button", { name: "Bard" }));
    expect(await screen.findByText("Lucky · Level 4")).toBeVisible();
    expect(screen.getByText("Max HP before saving")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confirm change" }));
    await waitFor(() => expect(original.recorder.saves).toHaveLength(1));
    const [moved] = original.recorder.saves;
    original.unmount();
    const movedId = outsideFeatureId(decision.replace("level:2", "level:4"));
    expect(moved.build.playChoices?.actions).toEqual({ [movedId]: false });
    expect(moved.build.featurePlacements).toEqual([{ key: movedId, hidden: true, level: 1 }]);
    const found = openDecisions(moved.build, sheet.entity, catalog);
    expect(found.decisions.some(row => row.label === "Class talent")).toBe(false);
    expect(found.setAside).toMatchObject([{ stop: "level:4", label: "Class talent" }]);
    const { recorder } = renderBuild(reprojectSheet(sheet, { build: moved.build }), options);
    await user.click(screen.getByRole("button", { name: /1 custom/ }));
    const finished = await backToPath(user);
    expect(finished.getByRole("heading", { level: 3 })).not.toHaveTextContent(/finished/i);
    await user.click(finished.getByText(/^What this level added/));
    expect(finished.getByText("Lucky")).toBeVisible();
    await user.click(await finished.findByRole("checkbox", { name: "Rune Knack" }));
    await user.click(finished.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [standard] = recorder.saves;
    expect(standard.build.playChoices?.actions?.[movedId]).toBeUndefined();
    expect(standard.build.featurePlacements?.some(row => row.key === movedId)).toBeFalsy();
    expect(standard.acquire?.[0].selections).toMatchObject([{ key: "talent", selections: [{ catalogId: KNACK }] }]);
    expect(standard.build.customNotes).toBeUndefined();
    expect(standard.build.features.some(row => row.source.catalogId === LUCKY)).toBe(false);
  });

  test("after the real pick and save, Reset to standard shows the standard feat picker; one save holds the standard feat and drops the note and the outside feat", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), [classTalent, runeSight, runeWard, runicSurge, lucky, knack]);
    await pickOutside(user);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes?.[0]?.kind).toBe("outsideList");
    expect(recorder.saves[0].build.features.some(feature => feature.source.catalogId === LUCKY)).toBe(true);

    const finished = await backToPath(user);
    expect(recorder.saves).toHaveLength(1);
    expect(screen.getAllByText("1 custom").length).toBeGreaterThan(0);
    await user.click(await finished.findByRole("checkbox", { name: "Rune Knack" }));
    await user.click(finished.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));

    const standard = recorder.saves[1];
    expect(standard.acquire).toEqual([expect.objectContaining({
      optionId: RUNE_IDS.runeguard, selections: [expect.objectContaining({ key: "talent", selections: [expect.objectContaining({ catalogId: KNACK })] })],
    })]);
    expect(standard.build.customNotes).toBeUndefined();
    // 09-R9: the standard answer replaces the outside one, so no leftover feat can answer another choice.
    expect(standard.build.features.some(feature => feature.source.catalogId === LUCKY)).toBe(false);
  });

  test("while the note stands, the outside feat answers no other choice: a species' feat choice stays open", async () => {
    const user = userEvent.setup();
    const anyFeat: PcCatalogOptionDetail = {
      id: 85, kind: "species", name: "Anyfolk", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], references: [],
      metadata: { sizes: ["Small"] }, choices: [{ kind: "feat", key: "gift", label: "Species feat", count: 1, filter: { families: ["O"] } }],
    };
    const sheet = ready();
    const { recorder } = renderBuild(
      reprojectSheet(sheet, { build: { ...sheet.build, species: { name: "Anyfolk", catalogId: 85, catalogRevision: 1, choices: [] } } }),
      [classTalent, runeSight, runeWard, runicSurge, lucky, knack, anyFeat],
    );
    await pickOutside(user);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    // Lucky is an origin feat, so held by hand it would answer Anyfolk's choice; picked outside a list, it answers nothing.
    await user.click(await screen.findByRole("button", { name: /^Origin/ }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(await stop.findByRole("button", { name: "Species feat" })).toHaveAccessibleDescription("To choose Not chosen");
  });

  test("cancelling the reopened chooser sends nothing and keeps the mark", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), [classTalent, runeSight, runeWard, runicSurge, lucky, knack]);
    await pickOutside(user);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const finished = await backToPath(user);
    expect(await finished.findByRole("checkbox", { name: "Rune Knack" })).toBeVisible();
    await user.click(finished.getByRole("button", { name: "Clear answers" }));
    expect(recorder.saves).toHaveLength(1);
    const list = await screen.findByRole("region", { name: "Custom choices" });
    expect(within(list).getByText(/Lucky \(outside the list\)/)).toBeVisible();
  });
});

describe("the way back from a choice answered outside the standard", () => {
  const catalogOptions = [runeguard, runeSight, runeWard, talentSurge, lucky];
  /** Tamsin with levels 1–4 recorded and Runic Surge held with its unanswered feat choice. */
  const holdingSurge = (kind: "ruleAside" | "outsideList" | undefined) => {
    const { build } = runeguardTamsin;
    const base = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], level: 4 }],
        levels: [1, 2, 3, 4].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
        features: [...build.features, {
          id: "feature-surge" as typeof build.features[number]["id"], name: "Runic Surge", category: "class" as const, acquiredAtLevel: 4, choices: [], paragraphs: [],
          source: { name: "Runic Surge", book: "IRONVALE", catalogId: RUNE_IDS.runicSurge, catalogRevision: 1 },
        }],
      },
    });
    const found = openDecisions(base.build, base.entity, { options: new Map(catalogOptions.map(option => [option.id, option])), failed: new Set() });
    const key = found.decisions.find(decision => decision.key.endsWith(":choice.talent"))?.key;
    expect(key).toBeDefined();
    if (kind === undefined || key === undefined) return { sheet: base, key: key ?? "" };
    return { sheet: reprojectSheet(base, { build: { ...base.build, customNotes: [{ decision: key, kind, label: "Rune talent note" }] } }), key };
  };

  test("Reset to standard for a set-aside choice removes the note in one save, and the choice is open again", async () => {
    const user = userEvent.setup();
    const { sheet } = holdingSurge("ruleAside");
    const { recorder } = renderBuild(sheet, catalogOptions);
    await user.click(screen.getByRole("button", { name: /custom/ }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toBeUndefined();
    expect(recorder.saves[0].acquire).toBeUndefined();
    await waitFor(() => expect(screen.getAllByText("1 open").length).toBeGreaterThan(0));
  });

  test("Reset to standard for an outside-the-list choice shows its standard chooser open again; the note stays until a standard answer is saved", async () => {
    const user = userEvent.setup();
    const { sheet } = holdingSurge("outsideList");
    const { recorder } = renderBuild(sheet, catalogOptions);
    await user.click(screen.getByRole("button", { name: /custom/ }));
    const list = await screen.findByRole("region", { name: "Custom choices" });
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    expect(await stop.findByRole("listitem", { name: /Rune talent/ })).toBeVisible();
    expect(recorder.saves).toEqual([]);
  });
});

describe("a typed answer to a choice that a re-import made a list (R1)", () => {
  const instrument = {
    kind: "proficiency" as const, key: "tool", label: "Musical instrument", count: 1,
    values: [{ value: "lute", label: "Lute" }, { value: "flute", label: "Flute" }],
  };
  /** Tamsin with levels 1–3 recorded who typed "Lute" when the class's instrument was a free-text choice. */
  const typedLute = () => {
    const { build } = runeguardTamsin;
    return reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], origin: { ...build.classes[0].origin, applied: ["choice.tool.Lute"] } }],
        levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
      },
    });
  };

  test("shows once, as a hint on the open choice's row; answering the choice drops the typed mark in the same save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(typedLute(), [{ ...runeguard, choices: [instrument] }, runeSight, runeWard, runicSurge]);
    await user.click(await screen.findByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    const row = within(stop.getByRole("listitem", { name: "Musical instrument" }));
    expect(row.getByText(/Typed earlier: Lute/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Class for this level" }));
    expect(stop.queryByText(/Typed for Runeguard/)).not.toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Musical instrument" }));
    await user.click(stop.getByRole("button", { name: /^Lute/ }));
    expect(row.queryByText(/Typed earlier/)).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.classes[0].origin.applied ?? []).not.toContain("choice.tool.Lute");
    expect(save.acquire).toEqual([expect.objectContaining({
      optionId: RUNE_IDS.runeguard, selections: [{ key: "tool", selections: [{ key: "lute", label: "Lute" }] }],
    })]);
  });
});

describe("a typed answer kept from before a choice was a real one (R1)", () => {
  const skillfolk: PcCatalogOptionDetail = {
    id: 86, kind: "species", name: "Skillfolk", source: "IRONVALE", origin: "homebrew", revision: 2, sections: [], references: [],
    metadata: { sizes: ["Small"] },
    choices: [{ kind: "skill", key: "craft", label: "Species skill", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] }],
  };

  test("shows once on the choice's row, and the save that answers the choice drops it", async () => {
    const user = userEvent.setup();
    const sheet = own(runeguardTamsin);
    const { recorder } = renderBuild(reprojectSheet(sheet, {
      build: { ...sheet.build, species: { name: "Skillfolk", catalogId: 86, catalogRevision: 1, applied: ["choice.craft.Lore of lutes"], choices: [] } },
    }), [...runeguardCatalog(), skillfolk]);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    const skillRow = within(await stop.findByRole("listitem", { name: "Species skill" }));
    expect(skillRow.getByText("Typed earlier: Lore of lutes")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Species skill" }));
    await user.click(stop.getByRole("button", { name: /^History/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.species?.applied ?? []).not.toContain("choice.craft.Lore of lutes");
    expect(recorder.saves[0].acquire).toEqual([expect.objectContaining({ optionId: 86 })]);
  });
});

// ─── O6, O7: a background's custom parts ──────────────────────────────────────────────────────────

describe("a background's custom parts in the Custom choices list (O6, O7)", () => {
  const BASE = { str: 8, dex: 13, con: 14, int: 15, wis: 12, cha: 10 };
  const options = () => [...runeguardCatalog(), ...catalogOptions()];
  const initiate = {
    id: "feature-initiate" as PcSheet["build"]["features"][number]["id"], name: "Magic Initiate (Cleric)", category: "feat" as const, choices: [], paragraphs: [],
    source: { name: "Magic Initiate (Cleric)", book: "XPHB", catalogId: CATALOG_IDS.initiateCleric },
  };
  /** Tamsin holding Acolyte with STR +2 / DEX +1 in place of its increases and Athletics / Stealth in place of its skills. */
  const customAcolyte = () => {
    const sheet = own(runeguardTamsin);
    return reprojectSheet(sheet, {
      entity: { ...sheet.entity, abilityScores: { ...BASE, str: 10, dex: 14 } },
      build: {
        ...sheet.build,
        background: {
          name: "Acolyte", book: "XPHB", catalogId: CATALOG_IDS.acolyte,
          custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }], skills: ["athletics", "stealth"] }, choices: [],
        },
        originScores: { method: "array", base: BASE },
        skills: { athletics: { rank: "proficient" }, stealth: { rank: "proficient" } },
        features: [...sheet.build.features, initiate],
      },
    });
  };
  const listed = async (user: User) => {
    await user.click(await screen.findByRole("button", { name: /custom/ }));
    return screen.findByRole("region", { name: "Custom choices" });
  };

  test("each customized part is a custom choice, counted custom on Origin and never open", async () => {
    const user = userEvent.setup();
    renderBuild(customAcolyte(), options());
    const list = await listed(user);
    expect(within(list).getAllByText("Customized")).toHaveLength(2);
    expect(within(list).getByText(/Acolyte: increases to any ability \(STR \+2, DEX \+1\)/)).toBeVisible();
    expect(within(list).getByText(/Acolyte: other proficiencies \(Athletics, Stealth\)/)).toBeVisible();
    const origin = screen.getByRole("button", { name: /^Origin/ });
    expect(origin).toHaveAccessibleDescription(/2 custom/);
    expect(origin).not.toHaveAccessibleDescription(/open/);
  });

  test("Reset to standard for the increases drops them in one save; the background's own increases are open at Origin", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(customAcolyte(), options());
    const list = await listed(user);
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for Acolyte: increases/ }));
    const question = within(await screen.findByRole("dialog", { name: "Reset to standard" }));
    expect(question.getByText(/the increases are open at Origin\. STR \+2, DEX \+1 go\./)).toBeVisible();
    await user.click(question.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    // The server takes the custom increases off the stored scores: no scores are sent.
    expect(save.build.background?.custom).toEqual({ skills: ["athletics", "stealth"] });
    expect(save.entity).toBeUndefined();
    expect(save.acquire).toBeUndefined();
  });

  test("Reset to standard for the proficiencies brings the background's skills back in one save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(customAcolyte(), options());
    const list = await listed(user);
    await user.click(within(list).getByRole("button", { name: /^Reset to standard for Acolyte: other proficiencies/ }));
    const question = within(await screen.findByRole("dialog", { name: "Reset to standard" }));
    expect(await question.findByText(/Insight, Religion come back\. athletics, stealth go\./i)).toBeVisible();
    await user.click(question.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toEqual({ abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] });
    expect(save.acquire).toEqual([{ optionId: CATALOG_IDS.acolyte, keys: [`${CATALOG_IDS.acolyte}:skill:insight`, `${CATALOG_IDS.acolyte}:skill:religion`] }]);
  });

  test("O7: linking a typed background to the Compendium takes its own increases, skills and tool away", async () => {
    const user = userEvent.setup();
    const sheet = own(runeguardTamsin);
    const typed = reprojectSheet(sheet, {
      entity: { ...sheet.entity, abilityScores: { ...BASE, str: 9, con: 15, cha: 11 } },
      build: {
        ...sheet.build,
        background: { name: "Lamplighter", custom: { abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }], skills: ["history"], tools: ["Lamp oil kit"] } },
        originScores: { method: "array", base: BASE },
        skills: { history: { rank: "proficient" } },
        training: { ...sheet.build.training, tools: ["Lamp oil kit"] },
      },
    });
    const { recorder } = renderBuild(typed, options());
    const list = await listed(user);
    expect(within(list).getByText(/Lamplighter/)).toBeVisible();
    await user.click(within(list).getByRole("button", { name: /^Link to a Compendium entry/ }));
    const picker = within(await screen.findByRole("dialog", { name: "Link background to the Compendium" }));
    await user.click(await picker.findByRole("option", { name: /^Acolyte\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Acolyte" }));
    const plan = within(await screen.findByRole("dialog", { name: "Link background to the Compendium" }));
    await user.click(plan.getByRole("button", { name: "Link and confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background).toMatchObject({ name: "Acolyte", catalogId: CATALOG_IDS.acolyte });
    expect(save.build.background?.custom).toBeUndefined();
    expect(save.build.skills.history?.rank ?? "none").toBe("none");
    expect(save.build.training.tools).not.toContain("Lamp oil kit");
    expect(save.entity?.abilityScores).toEqual(BASE);
  });
});

describe("an entry the Compendium changed since it was taken (owner's look, 2026-12-12)", () => {
  test("is listed by its name with one button, which opens the stop that holds its review", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild({ ...sheet, catalogStates: { [`class:${RUNE_IDS.classId}`]: "changed" as const } });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const list = within(await screen.findByRole("region", { name: "Custom choices" }));
    const row = within(list.getByRole("listitem"));
    expect(row.getAllByText(/changed in the Compendium/i)).toHaveLength(1);
    expect(row.getAllByRole("button")).toHaveLength(1);
    await user.click(row.getByRole("button", { name: `Review update for ${sheet.build.classes[0].origin.name}` }));
    expect(await screen.findByRole("form", { name: "Finished Level 1" })).toBeInTheDocument();
  });

  test("a removed entry says so and is only shown: there is nothing to update to", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild({ ...sheet, catalogStates: { [`class:${RUNE_IDS.classId}`]: "removed" as const } });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const row = within(within(await screen.findByRole("region", { name: "Custom choices" })).getByRole("listitem"));
    expect(row.getByText(/removed from the Compendium/i)).toBeInTheDocument();
    expect(row.getAllByRole("button").map(button => button.textContent)).toEqual(["Show"]);
  });
});

function dwarf(credit: number, hp: number) {
  const sheet = ready();
  const classId = RUNE_IDS.classId;
  const tough: PcFeature = {
    id: "feature-tough" as PcFeatureId, name: "Tough", category: "feat", choices: [], paragraphs: [],
    source: { name: "Tough", applied: ["effect.hp=level:2"] },
  };
  return reprojectSheet(sheet, {
    entity: { ...sheet.entity, hp, abilityScores: { ...sheet.entity.abilityScores, con: 14 } },
    build: {
      ...sheet.build, hpCredit: credit, species: { name: "Dwarf", book: "XPHB", applied: ["effect.hp=level:1"] },
      features: [...sheet.build.features, tough],
      classes: [{ ...sheet.build.classes[0], hitDie: 10 }],
      levels: [10, 6, 6].map((value, index) => ({ level: index + 1, classId, hp: { method: index ? "average" : "max", value }, spells: [] })),
    },
  });
}

test.each([3, 9])("Derive restores 28 recorded plus all 9 benefits with %i credited", async credit => {
  const user = userEvent.setup();
  const sheet = dwarf(credit, 40);
  const { recorder } = renderBuild(reprojectSheet(sheet, { build: {
    ...sheet.build, customNotes: [{ decision: "hp", kind: "typedValue", label: "Maximum HP typed: 40" }],
  } }));
  await openStop(user);
  await user.click(screen.getByRole("button", { name: /^Derive\b/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Derive maximum hit points" }));
  expect(dialog.getByText(/Maximum HP 40 → 37/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Confirm" }));
  expect(recorder.saves[0]).toMatchObject({ entity: { hp: 37 }, typedMaximum: true, confirmedMaximum: { maximum: 37, credit: 9 } });
  expect(recorder.saves[0].build.customNotes).toBeUndefined();
});

test.each([[false, 9], [true, 9], [false, 3]] as const)("a d6 level at CON +2 includes prior pending HP once (typed %s, credited %i)", async (typed, credit) => {
  const user = userEvent.setup();
  const wizard: PcCatalogOptionDetail = { ...runeguard, id: 797, name: "Wizard", metadata: { hitDie: { count: 1, faces: 6 } }, references: [] };
  const start = 28 + credit;
  const { recorder } = renderBuild(dwarf(credit, start), [...runeguardCatalog(), wizard]);
  const stop = await openStop(user);
  await user.click(stop.getByRole("button", { name: "Change class…" }));
  await user.click(await stop.findByRole("option", { name: /^Wizard\b/ }));
  await user.click(await stop.findByRole("button", { name: "Select Wizard" }));
  await user.click(stop.getByRole("button", { name: "Hit points" }));
  if (typed) {
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "46");
  }
  expect(stop.getByText(`Max HP ${start} → 46 (Dwarf +1, Tough +2)`, { exact: false })).toBeVisible();
  expect(stop.queryAllByText(/Dwarf \+3, Tough \+6.*included: 3.*Pending: \+6/)).toHaveLength(credit === 3 ? 1 : 0);
  await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
  const save = recorder.saves[0];
  expect(save).toMatchObject({ entity: { hp: typed ? 46 : start + 6 }, confirmedMaximum: { maximum: 46, credit: 12 } });
  expect(save.typedMaximum).toBe(typed ? true : undefined);
  expect(save.build.levels?.at(-1)?.hp?.value).toBe(4);
});

test("Undo removes a level's gain and both benefits from the confirmed maximum", async () => {
  const user = userEvent.setup();
  const sheet = dwarf(12, 46);
  const wizard = "wizard" as PcClassId;
  const { recorder } = renderBuild(reprojectSheet(sheet, { build: {
    ...sheet.build, classes: [...sheet.build.classes, { id: wizard, origin: { name: "Wizard" }, level: 1, hitDie: 6 }],
    levels: [...sheet.build.levels!, { level: 4, classId: wizard, hp: { method: "average", value: 4 }, spells: [] }],
  } }));
  await user.click(screen.getByRole("button", { name: "Build" }));
  await user.click(screen.getByRole("button", { name: "Level 4" }));
  await user.click(await screen.findByRole("button", { name: "Undo this level" }));
  expect(await screen.findByText(/Max HP 46 → 37 .*Dwarf -1, Tough -2/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Confirm change" }));
  expect(recorder.saves[0]).toMatchObject({ entity: { hp: 40 }, confirmedMaximum: { maximum: 37, credit: 9 } });
});

test("Derive cannot remove the typed note while an encounter controls HP", async () => {
  const user = userEvent.setup();
  const sheet = dwarf(3, 40);
  const { recorder } = renderBuild(reprojectSheet(sheet, { context: boundNeris.context, build: {
    ...sheet.build, customNotes: [{ decision: "hp", kind: "typedValue", label: "Maximum HP typed: 40" }],
  } }));
  await user.click(screen.getByRole("button", { name: "Build" }));
  await user.click(await screen.findByRole("button", { name: /^Derive\b/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Derive maximum hit points" }));
  expect(dialog.getByText(/after the encounter/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Confirm" })).toBeDisabled();
  expect(recorder.saves).toEqual([]);
});

test.each([true, false])("a shield blocks the checked Monk offer without changing the player's choice (accepted %s)", async accepted => {
  const user = userEvent.setup();
  const sheet = ready();
  const { barbarian, monk } = PC_ARMOR_FORMULAS;
  const option: PcCatalogOptionDetail = { ...runeguard, id: 798, name: "Monk", references: [],
    metadata: { hitDie: { count: 1, faces: 8 }, armorFormulas: [monk] } };
  const armored = reprojectSheet(sheet, {
    entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, dex: 14, con: 16, wis: 18 } },
    inventory: [{ rowId: "shield", name: "Shield", quantity: 1, equipped: true,
      rules: { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] } }],
    build: { ...sheet.build, armor: { options: [], manual: null, selectedId: barbarian.id },
      features: [...sheet.build.features, { id: "training" as PcFeatureId, name: "Training", category: "feat",
        source: { name: "Training", applied: ["effect.armor=formula:barbarian"] }, choices: [], paragraphs: [] }] },
  });
  expect(armored.calculated.ac.total).toBe(17);
  const { recorder } = renderBuild(armored, [...runeguardCatalog(), option]);
  const stop = await openStop(user);
  await user.click(stop.getByRole("button", { name: "Change class…" }));
  await user.click(await stop.findByRole("option", { name: /^Monk\b/ }));
  await user.click(await stop.findByRole("button", { name: "Select Monk" }));
  expect(await stop.findByText(/Monk.*shield.*Fallback AC 14/)).toBeVisible();
  const offer = stop.getByRole("checkbox", { name: "Use it" });
  expect(offer).toBeChecked();
  if (!accepted) await user.click(offer);
  await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
  expect(recorder.saves[0].build.armor.selectedId).toBe(accepted ? monk.id : barbarian.id);
});
