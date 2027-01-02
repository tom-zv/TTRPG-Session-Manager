import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, newPc, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// A stop keeps its answers per character across views, so every test gets a character of its own.
let nextId = 1900;
/** Old Bram without a class: milestone advancement, no level granted, Constitution 15 (+2). */
const classless = (hp: number): PcSheet => {
  const sheet = reprojectSheet(newPc, { entity: { ...newPc.entity, templateId: ++nextId, hp } });
  expect(sheet.build).toMatchObject({ classes: [], advancement: "milestone" });
  expect(sheet.play.grantedLevel).toBeUndefined();
  return sheet;
};

/** A browser's part: Build opens from its menu item or the chip, and closes from the view. */
function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderLevelOne(sheet: PcSheet, options = runeguardCatalog()) {
  const catalog = createFakeCatalog({ options });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
}

type User = ReturnType<typeof userEvent.setup>;

/**
 * Opens Build from the sheet's button or chip. A character with no class, background, species or scores opens
 * on Origin (O3); Level 1 is the next stop on the track.
 */
async function openLevelOne(user: User, button: "Build" | "Start at Origin") {
  // The chip's name adds what Origin leaves open ("Start at Origin, 4 open", D17).
  await user.click(screen.getByRole("button", { name: button === "Build" ? button : /^Start at Origin\b/ }));
  await screen.findByRole("form", { name: "Origin" });
  await user.click(screen.getByRole("button", { name: "Level 1" }));
  return within(await screen.findByRole("form", { name: "Level 1" }));
}

/**
 * The chip, which says to start at Origin on a new character, opens Build there; Level 1's first decision
 * is the class; picks Runeguard there, in the class's workspace.
 */
async function pickRuneguard(user: User) {
  expect(screen.queryByRole("button", { name: "Level up" })).not.toBeInTheDocument();
  const stop = await openLevelOne(user, "Start at Origin");
  expect(stop.getByRole("group", { name: "Class" })).toBeVisible();
  await user.click(stop.getByRole("button", { name: "Choose a class…" }));
  const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
  await user.click(await picker.findByRole("option", { name: /^Runeguard\b/ }));
  await user.click(await picker.findByRole("button", { name: "Select Runeguard" }));
  await waitFor(() => expect(stop.queryByRole("region", { name: "Choose a class" })).not.toBeInTheDocument());
  return stop;
}
type Stop = Awaited<ReturnType<typeof pickRuneguard>>;
/** Brings a decision of the stop into focus: its editor is drawn in the workspace. */
const focusOn = (user: User, stop: Stop, name: string) => user.click(stop.getByRole("button", { name }));

describe("a character without a class takes Level 1 in Build", () => {
  test("Runeguard picked on an empty build: one save with the class at level 1, its record at the class maximum, and the maximum set", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(classless(10));
    const stop = await pickRuneguard(user);

    expect(stop.getByRole("radio", { name: "Runeguard 1" })).toBeChecked();
    // What the level adds is the summary under the rows, closed until it is opened.
    const summary = await stop.findByText(/^What this level adds/);
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("Rune Sight")).toBeVisible();
    await focusOn(user, stop, "Hit points");
    // The stored maximum is the creation default, so the class maximum is preselected: d12 + 2, not 10 + 14.
    expect(stop.getByRole("radio", { name: "Class maximum (14)" })).toBeChecked();
    expect(stop.getByRole("radio", { name: "Keep the current maximum (10)" })).not.toBeChecked();
    expect(stop.getByText(/Maximum HP 10 → 14/)).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const [taken] = save.build.classes;
    expect(save.build.classes).toEqual([
      expect.objectContaining({ level: 1, hitDie: 12, origin: expect.objectContaining({ name: "Runeguard", catalogId: RUNE_IDS.runeguard }) }),
    ]);
    expect(save.build.startingClassId).toBe(taken.id);
    expect(save.build.levels).toEqual([{ level: 1, classId: taken.id, hp: { method: "max", value: 12 }, spells: [] }]);
    expect(save.entity).toEqual({ hp: 14 });
    expect(save.acquire).toEqual([{
      optionId: RUNE_IDS.runeguard, classId: taken.id,
      keys: expect.arrayContaining([`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeSight}`]),
    }]);
    expect(save.acquire?.[0].keys).not.toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`);
    // The level is taken and nothing more is granted: the stop goes.
    await waitFor(() => expect(screen.queryByRole("form", { name: /^Level / })).not.toBeInTheDocument());
  });

  test("before Confirm, the loose ends name the starting gear of the class picked here (P5-U10)", async () => {
    const user = userEvent.setup();
    const catalog = runeguardCatalog().map(option => option.id !== RUNE_IDS.runeguard ? option : {
      ...option, metadata: { ...option.metadata, equipmentSuggestions: [
        { name: "javelin", source: "xphb", quantity: 4, group: "A" }, { name: "flask of oil", source: "xphb", quantity: 2, group: "A" }, { kind: "text" as const, label: "75 GP", group: "B" },
      ] },
    });
    renderLevelOne(reprojectSheet(classless(10), { inventory: [] }), catalog);
    await pickRuneguard(user);
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("Runeguard")).toBeInTheDocument();
    expect(looseEnds.getByText("A: 4 Javelins, 2 Flasks of oil")).toBeInTheDocument();
    expect(looseEnds.getByText("B: 75 GP")).toBeInTheDocument();
  });

  test("an older character with 31 hit points keeps its maximum by default: no hit points in the save and none in the record", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(classless(31));
    const stop = await pickRuneguard(user);
    await focusOn(user, stop, "Hit points");

    expect(stop.getByRole("radio", { name: "Keep the current maximum (31)" })).toBeChecked();
    expect(stop.getByText("Maximum HP stays 31.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.entity).toBeUndefined();
    expect(save.build.startingHitPoints).toBe("keep");
    expect(save.build.levels).toEqual([{ level: 1, classId: save.build.classes[0].id, spells: [] }]);
  });

  test.each([1, 10])("restarting with a deliberately kept %i HP does not replace it with the class die", async hp => {
    const user = userEvent.setup();
    const sheet = classless(hp);
    const { recorder } = renderLevelOne(reprojectSheet(sheet, { build: { ...sheet.build, startingHitPoints: "keep" } }));
    const stop = await pickRuneguard(user);
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("radio", { name: `Keep the current maximum (${hp})` })).toBeChecked();
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toBeUndefined();
    expect(recorder.saves[0].build.startingHitPoints).toBe("keep");
  });

  test("after undo the 1 HP floor defaults to the new die with the current Constitution", async () => {
    const user = userEvent.setup();
    const sheet = classless(1);
    const { recorder } = renderLevelOne(reprojectSheet(sheet, {
      build: { ...sheet.build, startingHitPoints: "max" },
      entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, con: 16 } },
    }));
    const stop = await pickRuneguard(user);
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("radio", { name: "Class maximum (15)" })).toBeChecked();
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ hp: 15 });
    expect(recorder.saves[0].build.startingHitPoints).toBeUndefined();
  });

  test.each([[31, {}], [10, { rollOwed: true }]])("in an encounter, a first level at %i hit points owes its roll only when the maximum would not be kept", async (hp, mark) => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(reprojectSheet(classless(hp), { context: boundNeris.context }));
    const stop = await pickRuneguard(user);
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.entity).toBeUndefined();
    expect(save.build.levels).toEqual([{ level: 1, classId: save.build.classes[0].id, spells: [], ...mark }]);
  });

  test("the class maximum can still be chosen over a kept maximum", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(classless(31));
    const stop = await pickRuneguard(user);
    await focusOn(user, stop, "Hit points");

    await user.click(stop.getByRole("radio", { name: "Class maximum (14)" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ hp: 14 });
    expect(recorder.saves[0].build.levels).toEqual([{ level: 1, classId: recorder.saves[0].build.classes[0].id, hp: { method: "max", value: 12 }, spells: [] }]);
  });

  test("P6-N6: scores nobody chose stay an open, counted Origin row once Level 1 is confirmed", async () => {
    const user = userEvent.setup();
    const base = classless(10);
    // Made in Build: a background, a species and its languages answered at Origin, the scores never chosen (every one the default 10).
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } },
      build: { ...base.build, background: { name: "Sage", book: "XPHB" }, species: { name: "Dwarf", book: "XPHB" }, originScores: undefined,
        training: { ...base.build.training, languages: ["Common", "Dwarvish", "Elvish"] } },
    });
    const { recorder } = renderLevelOne(sheet);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const origin = () => within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Origin/ });
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b1 open\b/));
    await user.click(screen.getByRole("button", { name: "Level 1" }));
    const stop = within(await screen.findByRole("form", { name: "Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await picker.findByRole("option", { name: /^Runeguard\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Runeguard" }));
    await user.click(await stop.findByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.originScores).toBeUndefined();

    // With the class, the scores are still to choose: Origin counts them, and its row says so, not "Done STR 10 …".
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b1 open\b/));
    await user.click(origin());
    const again = within(await screen.findByRole("form", { name: "Origin" }));
    expect(again.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("To choose Not chosen");
    expect(again.getByText("1 choice left blank: it stays open on this stop")).toBeVisible();
  });

  test("leaving Build without a class saves nothing, and the stop is there again next time", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(classless(10));
    const stop = await openLevelOne(user, "Build");
    // Opened from the sheet (not right after creation), the stop waits with its class decision closed.
    expect(screen.queryByRole("dialog", { name: "Choose a class" })).not.toBeInTheDocument();
    expect(stop.queryByRole("region", { name: "Choose a class" })).not.toBeInTheDocument();
    expect(stop.getByRole("button", { name: "Confirm Level 1" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Back to sheet" }));
    expect((await openLevelOne(user, "Start at Origin")).getByRole("button", { name: "Choose a class…" })).toBeVisible();
    expect(recorder.saves).toEqual([]);
  });
});

describe("a typed class at Level 1", () => {
  test("shows no maximum until a hit die is chosen, and the message that asked for one goes once it is", async () => {
    const user = userEvent.setup();
    renderLevelOne(classless(10));
    const stop = await openLevelOne(user, "Start at Origin");
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Homebrew Knight");
    await user.click(within(picker.getByRole("region", { name: "Custom" })).getByRole("button", { name: "Custom: “Homebrew Knight”" }));

    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("radio", { name: "Class maximum" })).toBeChecked();
    expect(stop.getByText("Choose a hit die first.")).toBeVisible();
    expect(stop.queryByText(/Maximum HP 10 → /)).not.toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    expect(await stop.findByText("Choose a Hit Die for Homebrew Knight.")).toBeVisible();
    await focusOn(user, stop, "Class");
    await user.selectOptions(await stop.findByRole("combobox", { name: "Hit Die" }), "10");
    expect(stop.queryByText("Choose a Hit Die for Homebrew Knight.")).not.toBeInTheDocument();
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("radio", { name: "Class maximum (12)" })).toBeChecked();
  });
});

describe("a class's typed choice at Level 1", () => {
  test("is asked in its own row, answered by typing, and kept on the class origin in the level's one save", async () => {
    const user = userEvent.setup();
    const toolClass = { ...runeguard, choices: [{ kind: "manual" as const, key: "tool", label: "Artisan's tool", text: "Any artisan's tool" }] };
    const { recorder } = renderLevelOne(classless(10), [toolClass, runeSight, runeWard, runicSurge]);
    const stop = await pickRuneguard(user);
    await focusOn(user, stop, "Artisan's tool");
    await user.type(await stop.findByRole("textbox", { name: /Any artisan/ }), "Smith's tools");
    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes[0].origin.applied).toEqual(["choice.tool.Smith's tools"]);
    expect(recorder.saves[0].acquire?.[0].selections).toBeUndefined();
  });
});

describe("O9: a choice of the class's first level is drawn once", () => {
  test("its name is one row, its chooser is in that row's panel only, and what the level adds is a closed summary listing each feature once", async () => {
    const user = userEvent.setup();
    const skills = {
      kind: "skill" as const, key: "skills", label: "Choose skill proficiencies", count: 2,
      values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
    };
    const { recorder } = renderLevelOne(classless(10), [{ ...runeguard, choices: [skills] }, runeSight, runeWard, runicSurge]);
    const stop = await pickRuneguard(user);

    // One row, no "This adds" row, no list of the level's choices, no plan line waiting for it.
    expect(stop.getAllByText("Runeguard · Skill proficiencies (2)")).toHaveLength(1);
    expect(stop.queryByRole("button", { name: "This adds" })).not.toBeInTheDocument();
    expect(stop.queryByRole("region", { name: "Choices at this level" })).not.toBeInTheDocument();
    expect(stop.queryByText(/Waits for/)).not.toBeInTheDocument();
    await focusOn(user, stop, "Runeguard · Skill proficiencies (2)");
    const panel = within(stop.getByRole("region", { name: "Runeguard · Skill proficiencies (2)" }));
    // The panel names the decision once and holds the chips; nothing else of the level.
    expect(stop.getAllByText("Runeguard · Skill proficiencies (2)")).toHaveLength(2);
    expect(panel.queryByText("Rune Sight")).not.toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: /^Athletics/ }));
    await user.click(panel.getByRole("button", { name: /^Religion/ }));
    expect(stop.getAllByRole("button", { name: /^Athletics/ })).toHaveLength(1);
    expect(stop.getByRole("button", { name: "Runeguard · Skill proficiencies (2)" })).toHaveAccessibleDescription("Done Athletics, Religion · 2 of 2");

    const summary = stop.getByText(/^What this level adds/);
    const disclosure = summary.closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    await user.click(summary);
    expect(within(disclosure).getAllByText("Rune Sight")).toHaveLength(1);
    expect(within(disclosure).queryByRole("checkbox")).not.toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.[0].selections).toEqual([
      { key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "religion", label: "Religion" }] },
    ]);
  });
});

test.each([
  { choice: "default", ac: 19, revision: 1, armor: "derived" },
  { choice: "decline", ac: 19, revision: 1, armor: "derived" },
  { choice: "manual", ac: 19, revision: 1, armor: "manual" },
  { choice: "untyped", ac: 12, revision: 0, armor: "first" },
  { choice: "after GM edit", ac: 12, revision: 1, armor: "first" },
  { choice: "stored", ac: 12, revision: 1, armor: "manual" },
])("a new class feature offers its AC once on the level save ($choice)", async ({ choice, ac, revision, armor }) => {
  const user = userEvent.setup();
  const sheet = classless(10);
  const stored = { ...sheet.build, armor: { options: [], manual: armor === "manual" ? ac : null } };
  const { recorder } = renderLevelOne(reprojectSheet(sheet, {
    entity: { ...sheet.entity, ac, abilityScores: { ...sheet.entity.abilityScores, dex: 14, wis: 18 } },
    revisions: { build: revision },
    build: armor === "first" ? null : stored,
    inventory: choice === "after GM edit" ? [{
      rowId: "ring", name: "Ring", equipped: true, quantity: 1,
      rules: { category: "ring", effects: [{ kind: "add", to: "ac", amount: 1 }] },
    }] : [],
  }), runeguardCatalog().map(option => option.id === runeSight.id
    ? { ...option, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.monk] } } : option));
  const stop = await pickRuneguard(user);
  const total = choice === "after GM edit" ? 17 : 16;
  expect(await stop.findByText(new RegExp(`Armor Class ${total} with Unarmored Defense`))).toBeVisible();
  if (armor === "manual") {
    expect(stop.getByText(new RegExp(`Manual AC ${ac}`))).toBeVisible();
    expect(stop.queryByRole("checkbox", { name: "Use it" })).toBeNull();
  } else {
    const offer = stop.getByRole("checkbox", { name: "Use it" });
    expect(offer).toBeChecked();
    if (choice === "decline") await user.click(offer);
  }
  await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
  expect(recorder.saves[0].build.armor.selectedId).toBe(choice === "default" || armor === "first" ? "formula:monk" : undefined);
});

describe("SL-W4: a class whose subclass starts at level 1", () => {
  const sorc = catalogOption({
    id: 980, kind: "class", name: "Sorcerer", source: "PHB", origin: "imported",
    metadata: { hitDie: { count: 1, faces: 6 }, savingThrows: ["con", "cha"], subclassEntryLevel: 1 },
  });
  const lunarFeature = catalogOption({ id: 982, kind: "subclassFeature", name: "Moon Gift", source: "DSotDQ", origin: "imported", level: 1 });
  const lunar = catalogOption({
    id: 981, kind: "subclass", name: "Lunar Sorcery", source: "DSotDQ", origin: "imported", level: 1,
    parent: { id: sorc.id, kind: "class", name: sorc.name, source: sorc.source, origin: sorc.origin },
    references: [{ relation: "progression", option: lunarFeature, level: 1 }],
  });

  test("offers the subclass on Level 1, labels it at level 1, and saves class and subclass together", async () => {
    const user = userEvent.setup();
    const { recorder } = renderLevelOne(classless(10), [sorc, lunar, lunarFeature, runeguard, runeSight]);
    const stop = await openLevelOne(user, "Start at Origin");
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const classPicker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await classPicker.findByRole("option", { name: /^Sorcerer\b/ }));
    await user.click(await classPicker.findByRole("button", { name: "Select Sorcerer" }));

    const row = await stop.findByRole("listitem", { name: "Subclass · arrives at Sorcerer 1" });
    await user.click(within(row).getByRole("button", { name: "Choose…" }));
    const subPicker = within(await stop.findByRole("region", { name: "Choose Sorcerer subclass" }));
    await user.click(await subPicker.findByRole("option", { name: /^Lunar Sorcery\b/ }));
    await user.click(await subPicker.findByRole("button", { name: "Select Lunar Sorcery" }));

    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.classes[0]).toMatchObject({
      level: 1,
      origin: expect.objectContaining({ name: "Sorcerer", catalogId: sorc.id }),
      subclass: expect.objectContaining({ name: "Lunar Sorcery", catalogId: lunar.id }),
    });
    expect(save.acquire?.map(request => request.optionId)).toEqual(expect.arrayContaining([sorc.id, lunar.id]));
  });

  test("an existing level-1 Sorcerer without a subclass advancing to level 2 still labels the subclass as arriving at level 1", async () => {
    const user = userEvent.setup();
    const base = classless(8);
    const classId = "sorc-1" as typeof base.build.classes[number]["id"];
    const sheet = withGrantedLevel(reprojectSheet(base, {
      build: {
        ...base.build,
        startingClassId: classId,
        classes: [{ id: classId, origin: { name: "Sorcerer", catalogId: sorc.id, book: "PHB", choices: [] }, level: 1, hitDie: 6 }],
        levels: [{ level: 1, classId, hp: { method: "max", value: 6 }, spells: [] }],
      },
    }), 2);
    renderLevelOne(sheet, [sorc, lunar, lunarFeature]);
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    expect(await stop.findByRole("listitem", { name: "Subclass · arrives at Sorcerer 1" })).toBeVisible();
  });

  test("multiclassing into a level-1 subclass class offers the subclass on that stop", async () => {
    const user = userEvent.setup();
    const base = classless(12);
    const rgId = "rg-1" as typeof base.build.classes[number]["id"];
    const sheet = withGrantedLevel(reprojectSheet(base, {
      build: {
        ...base.build,
        startingClassId: rgId,
        classes: [{ id: rgId, origin: { name: "Runeguard", catalogId: runeguard.id, choices: [] }, level: 1, hitDie: 12 }],
        levels: [{ level: 1, classId: rgId, hp: { method: "max", value: 12 }, spells: [] }],
      },
    }), 2);
    renderLevelOne(sheet, [runeguard, runeSight, sorc, lunar, lunarFeature]);
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const classPicker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    await user.click(await classPicker.findByRole("option", { name: /^Sorcerer\b/ }));
    await user.click(await classPicker.findByRole("button", { name: "Select Sorcerer" }));
    expect(await stop.findByRole("listitem", { name: "Subclass · arrives at Sorcerer 1" })).toBeVisible();
  });
});
