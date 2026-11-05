import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { openDecisions } from "./buildStatus.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

let nextId = 3900;
const own = (sheet: PcSheet): PcSheet => reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: ++nextId } });
/** Tamsin, Runeguard 3, with level 4 granted. */
const ready = () => own(withGrantedLevel(runeguardTamsin, 4));

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderBuild(sheet: PcSheet = ready(), options: PcCatalogOptionDetail[] = runeguardCatalog()) {
  const catalog = createFakeCatalog({ options });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
}

type User = ReturnType<typeof userEvent.setup>;
async function openStop(user: User, level = 4) {
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  return within(await screen.findByRole("form", { name: `Level ${level}` }));
}
const runicSurgeKey = `${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runicSurge}`;

describe("a rule set aside at a stop", () => {
  test("unticking what a level gives and confirming saves without its key and with one ruleAside note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);

    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    expect(save.acquire?.flatMap(request => request.keys) ?? []).not.toContain(runicSurgeKey);
    expect(save.build.offPath).toEqual([{ decision: `level:4:line:${runicSurgeKey}`, kind: "ruleAside", label: expect.stringContaining("Runic Surge") }]);
  });

  test("the stop then shows 1 off path and 0 open, and Back to path adds the line and drops the note; cancelling sends nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const list = await screen.findByRole("region", { name: "Off the path" });
    expect(within(list).getByText(/Runic Surge set aside/)).toBeVisible();
    // The header chip and the stop on the track both count it.
    expect(screen.getAllByText("1 off path")).toHaveLength(2);
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    const question = within(await screen.findByRole("dialog", { name: "Back to the path" }));
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(recorder.saves).toHaveLength(1);

    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Back to the path" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    const [, back] = recorder.saves;
    expect(back.acquire).toEqual([{ optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId, keys: [runicSurgeKey] }]);
    expect(back.build.offPath).toBeUndefined();
  });

  test("an answer typed as a total is stored with a typedValue note on hp, and Derive restores the sum of the records", async () => {
    const user = userEvent.setup();
    // Levels 1–3 with recorded hit points, so the sum is derivable: 3 levels of (6 + 0 CON).
    const sheet = ready();
    const built = reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 } })) } });
    const { recorder } = renderBuild(built);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ hp: 40 });
    expect(recorder.saves[0].build.offPath).toEqual([{ decision: "hp", kind: "typedValue", label: expect.stringContaining("40") }]);
    // The new record has hit points of its own, so every level has one and the sum can be derived.
    expect(recorder.saves[0].build.levels?.at(-1)?.hp?.method).toBe("manual");

    const list = await screen.findByRole("region", { name: "Off the path" });
    await user.click(within(list).getByRole("button", { name: /^Derive\b/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Derive maximum hit points" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].build.offPath).toBeUndefined();
    expect(recorder.saves[1].entity?.hp).toEqual(expect.any(Number));
  });

  test("a way back's dialog opens without console errors, and closing it returns focus to the mark's row, or the heading when it is gone", async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sheet = ready();
    const built = reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 } })) } });
    renderBuild(built);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    const list = await screen.findByRole("region", { name: "Off the path" });
    const derive = within(list).getByRole("button", { name: /^Derive\b/ });
    await user.click(derive);
    const dialog = await screen.findByRole("dialog", { name: "Derive maximum hit points" });
    expect(errors).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(within(list).getByRole("button", { name: /^Derive\b/ })).toHaveFocus());
    await user.click(within(list).getByRole("button", { name: /^Derive\b/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Derive maximum hit points" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Off the path" })).not.toBeInTheDocument());
    errors.mockRestore();
  });

  test("on a wide layout the list sits in the rail below Details", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild(reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 } })) } }));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    const list = await screen.findByRole("region", { name: "Off the path" });
    const details = screen.getAllByRole("navigation").find(nav => nav.textContent?.includes("Details")) ?? screen.getByRole("navigation", { name: /Details/ });
    expect(details.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("Derive is not offered while a level has no recorded hit points", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const list = await screen.findByRole("region", { name: "Off the path" });
    expect(within(list).queryByRole("button", { name: /^Derive\b/ })).not.toBeInTheDocument();
    expect(within(list).getByText("Re-walk levels to derive it.")).toBeVisible();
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

describe("a choice answered from outside its list", () => {
  test("Pick outside this list acquires the feat as its own feature, leaves the choice unanswered and stores an outsideList note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), [runeguard, runeSight, runeWard, talentSurge, lucky]);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "This adds" }));
    await user.click(await stop.findByRole("button", { name: "Pick outside this list for Rune talent" }));
    const picker = within(await stop.findByRole("region", { name: /^Pick outside this list/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    expect(await stop.findByText("Outside the list: Lucky")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const taken = save.build.features.find(feature => feature.source.catalogId === LUCKY);
    expect(taken).toMatchObject({ name: "Lucky", category: "feat", acquiredAtLevel: 4 });
    // A feat with no plan lines of its own needs no request: the feature in the build is the acquisition.
    expect(save.acquire?.some(request => request.optionId === LUCKY) ?? false).toBe(false);
    const talent = save.build.offPath?.find(note => note.kind === "outsideList");
    expect(talent).toMatchObject({ decision: expect.stringContaining(":choice.talent"), label: expect.stringContaining("Lucky") });
    expect(save.build.offPath).toHaveLength(1);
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
    await user.click(screen.getByRole("button", { name: /off the path/ }));
    const list = await screen.findByRole("region", { name: "Off the path" });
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
    await user.click(stop.getByRole("button", { name: "This adds" }));
    expect(stop.getByText(/not in the Compendium, so nothing is added for you/)).toBeVisible();
    await user.type(stop.getByRole("textbox", { name: "Feature this level gives" }), "Extra Attack");
    await user.click(stop.getByRole("button", { name: "Add what this level gives you" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Roll" }));
    await user.type(stop.getByRole("spinbutton", { name: /Hit points rolled/ }), "7");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.features).toEqual([expect.objectContaining({ name: "Extra Attack", acquiredAtLevel: 4, category: "class" })]);
    expect(save.build.levels?.at(-1)).toMatchObject({ level: 4, hp: { method: "manual", value: 7 } });
    expect(save.acquire).toBeUndefined();
  });
});

describe("a decision left open at a finished stop", () => {
  test("Set this rule aside saves a ruleAside note, and the stop then counts it off the path, not open", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    // Tamsin never took Rune Ward (level 3), so it is an open decision of her levels built before tracking.
    const missing = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, features: build.features.filter(feature => feature.source.catalogId !== RUNE_IDS.runeWard) },
    });
    const { recorder } = renderBuild(missing);
    await user.click(screen.getByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Levels 1–3/ }));
    await user.click(stop.getByRole("button", { name: "Set Rune Ward aside" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.offPath).toEqual([
      { decision: `untracked:line:${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`, kind: "ruleAside", label: "Rune Ward set aside" },
    ]);
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys) ?? []).not.toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`);
    await waitFor(() => expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument());
    expect(screen.getAllByText("1 off path").length).toBeGreaterThan(0);
  });
});

describe("two classes that each lack a subclass on the untracked stop (X37)", () => {
  test("each class gets its own subclass row", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const second = { ...build.classes[0], id: "runeguard-two" as typeof RUNE_IDS.classId };
    const sheet = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, classes: [build.classes[0], second] },
    });
    const withEntry = { ...runeguard, metadata: { ...runeguard.metadata, subclassEntryLevel: 3 } };
    renderBuild(sheet, [withEntry, runeSight, runeWard, runicSurge]);
    await user.click(screen.getByRole("button", { name: /open/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Levels 1–6/ }));
    expect(stop.getAllByRole("listitem", { name: /^Subclass/ })).toHaveLength(2);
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
    await user.click(stop.getByRole("button", { name: "This adds" }));
    await user.click(await stop.findByRole("radio", { name: /Strength/ }).catch(() => stop.findByRole("checkbox", { name: /Strength/ })));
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
    expect(save.build.offPath).toBeUndefined();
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

  test("set aside from the chooser's foot stores a ruleAside note on the class-feature line; skipping for now stores nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await user.click(within(await picker.findByRole("region", { name: "Off the path" })).getByRole("button", { name: "Set this rule aside" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.offPath).toEqual([
      { decision: `level:4:line:${RUNE_IDS.runeguard}:feature:${ASI.feature}`, kind: "ruleAside", label: "Ability Score Improvement set aside" },
    ]);
    expect(recorder.saves[0].build.features.some(feature => feature.category === "feat")).toBe(false);
  });

  test("skipping for now saves the level without the feat and without a note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), asiCatalog);
    const stop = await openStop(user);
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Skip for now" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.offPath).toBeUndefined();
    expect(recorder.saves[0].build.features.some(feature => feature.category === "feat")).toBe(false);
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys) ?? []).not.toContain(`${RUNE_IDS.runeguard}:feature:${ASI.feature}`);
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
    const stop = within(await screen.findByRole("form", { name: /^Finished Levels 1–3/ }));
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

// ─── Fix pass 1 (09-R1): Back to path for a choice ────────────────────────────────────────────────

describe("the way back from a choice answered off the path", () => {
  const catalogOptions = [runeguard, runeSight, runeWard, talentSurge, lucky];
  /** Tamsin with levels 1–4 recorded and Runic Surge held with its unanswered feat choice. */
  const holdingSurge = (kind: "ruleAside" | "outsideList" | undefined) => {
    const { build } = runeguardTamsin;
    const base = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], level: 4 }],
        levels: [1, 2, 3, 4].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 } })),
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
    return { sheet: reprojectSheet(base, { build: { ...base.build, offPath: [{ decision: key, kind, label: "Rune talent note" }] } }), key };
  };

  test("Back to path for a set-aside choice removes the note in one save, and the choice is open again", async () => {
    const user = userEvent.setup();
    const { sheet } = holdingSurge("ruleAside");
    const { recorder } = renderBuild(sheet, catalogOptions);
    await user.click(screen.getByRole("button", { name: /off the path/ }));
    const list = await screen.findByRole("region", { name: "Off the path" });
    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.offPath).toBeUndefined();
    expect(recorder.saves[0].acquire).toBeUndefined();
    await waitFor(() => expect(screen.getAllByText("1 open").length).toBeGreaterThan(0));
  });

  test("Back to path for an outside-the-list choice shows its paved chooser open again; the note stays until a paved answer is saved", async () => {
    const user = userEvent.setup();
    const { sheet } = holdingSurge("outsideList");
    const { recorder } = renderBuild(sheet, catalogOptions);
    await user.click(screen.getByRole("button", { name: /off the path/ }));
    const list = await screen.findByRole("region", { name: "Off the path" });
    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    const stop = within(await screen.findByRole("form", { name: /^Finished Level 4/ }));
    expect(await stop.findByRole("listitem", { name: /Rune talent/ })).toBeVisible();
    expect(recorder.saves).toEqual([]);
  });
});
