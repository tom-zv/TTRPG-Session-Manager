import { createRef, useState, type RefObject } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId, PcInventoryRow, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin as tamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { CATALOG_IDS, catalogOption, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, gmContext, newPc, NERIS_IDS, reprojectSheet, withFinishedOrigin, withGrantedLevel } from "../testSupport/fixtures.js";
import { deferred, renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

/** Tamsin, Runeguard 3, with an Origin that has nothing left to choose, so what is open is her levels' (D17). */
const runeguardTamsin = reprojectSheet(tamsin, { build: withFinishedOrigin(tamsin.build) });

// A stop keeps its answers per character across views, so every test gets a character of its own.
let nextId = 900;
const own = (sheet: PcSheet): PcSheet => reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: ++nextId } });
/** Tamsin, Runeguard 3, with level 4 granted. */
const ready = () => own(withGrantedLevel(runeguardTamsin, 4));

const stonebound: PcCatalogOptionDetail = {
  id: RUNE_IDS.stonebound, kind: "subclass", name: "Stonebound", source: "IRONVALE", origin: "homebrew", level: 3, revision: 1,
  parent: { id: runeguard.id, kind: "class", name: runeguard.name, source: runeguard.source, origin: runeguard.origin },
  sections: [{ text: "Wardens bound to the mountain." }], metadata: {}, choices: [], references: [],
};
/** The Runeguard catalog with a subclass whose row says level 3, and the class's own entry level if given. */
const withSubclass = (subclassEntryLevel?: number): PcCatalogOptionDetail[] => [
  { ...runeguard, metadata: { ...runeguard.metadata, ...(subclassEntryLevel !== undefined ? { subclassEntryLevel } : {}) } },
  runeSight, runeWard, runicSurge, stonebound,
];

/** A browser's part: Build opens from its menu item or the chip, and closes from the view. */
function BuildHost({ leaveGuard }: { leaveGuard?: RefObject<LeaveGuard | null> }) {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} leaveGuard={leaveGuard} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderBuild(
  options: Partial<Parameters<typeof renderSheet>[1]> = {}, catalogOptions: PcCatalogOptionDetail[] | null = runeguardCatalog(),
  leaveGuard?: RefObject<LeaveGuard | null>,
) {
  const catalog = createFakeCatalog({ options: catalogOptions ?? [] });
  const host = <BuildHost leaveGuard={leaveGuard} />;
  const ui = catalogOptions ? <PcCatalogAdapterContext.Provider value={catalog.adapter}>{host}</PcCatalogAdapterContext.Provider> : host;
  return { ...renderSheet(ui, { sheet: ready(), ...options }), catalog };
}

type User = ReturnType<typeof userEvent.setup>;

async function openStop(user: User, level = 4) {
  // The chip's name adds what is still open ("Level up, 2 open").
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  return within(await screen.findByRole("form", { name: `Level ${level}` }));
}

type Stop = Awaited<ReturnType<typeof openStop>>;
/** Brings a decision of the stop into focus: its chooser or editor is drawn in the decision's panel. */
const focusOn = (user: User, stop: Stop, name: string) => user.click(stop.getByRole("button", { name }));
const subclassRow = (stop: Stop) => within(stop.getByRole("listitem", { name: /^Subclass/ }));
/** Details' summary at the rail's foot (a native `<details>`), which opens and closes it. */
function detailsSummary() {
  const summary = screen.getByText("Edit by hand").closest("summary");
  if (!summary) throw new Error("No Details disclosure");
  return summary;
}
/** Details' entries, opening the disclosure first when it is collapsed. */
async function detailsNav(user: User) {
  const summary = detailsSummary();
  if (!summary.parentElement?.hasAttribute("open")) await user.click(summary);
  return within(screen.getByRole("navigation", { name: "Details" }));
}
/** A Details section, chosen at the rail's foot: it shows in place of the stop. */
async function showDetails(user: User, name: string) {
  await user.click((await detailsNav(user)).getByRole("button", { name }));
  return within(screen.getByRole("form", { name: "Build" }));
}

const record = (level: number, hp?: { method: "max" | "average" | "roll" | "manual"; value: number }) =>
  ({ level, classId: RUNE_IDS.classId, spells: [], ...(hp ? { hp } : {}) });

describe("the Level stop takes a level as the dialog did", () => {
  test("level 3 → 4 sends only the new level's keys, the level, the hit points and the level's record", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);

    // Only what level 4 adds, in the summary under the rows: Runic Surge, read-only. What Tamsin holds is not listed.
    expect(stop.queryByRole("button", { name: "This adds" })).not.toBeInTheDocument();
    const summary = await stop.findByText(/^What this level adds/);
    await user.click(summary);
    const plan = within(summary.closest("details")!);
    expect(plan.getByText("Runic Surge")).toBeVisible();
    expect(plan.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(plan.getByText("Rune Charges 6 → 8")).toBeVisible();
    for (const held of [/Rune Ward/, /^Rune Charges$/, /Hit Die d12/, /Already has/, /earlier level/]) {
      expect(plan.queryByText(held)).not.toBeInTheDocument();
    }
    await focusOn(user, stop, "Hit points");
    expect(stop.getByText(/Maximum HP 7 → 15/)).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    // The granted level is taken: nothing more is available, so the stop goes.
    await waitFor(() => expect(screen.queryByRole("form", { name: /^Level / })).not.toBeInTheDocument());

    expect(recorder.saves).toHaveLength(1);
    const [save] = recorder.saves;
    expect(save.expectedRevision).toBe(5);
    expect(save.build.classes).toMatchObject([{ id: RUNE_IDS.classId, level: 4, hitDie: 12 }]);
    expect(save.build.levels).toEqual([...runeguardTamsin.build.levels!, record(4, { method: "average", value: 7 })]);
    expect(save.entity).toEqual({ hp: 15 });
    expect(save.acquire).toEqual([
      { optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId, keys: [`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runicSurge}`] },
    ]);
  });

  test("a class the GM hid since the sheet loaded says it is no longer available and still levels up", async () => {
    const user = userEvent.setup();
    const { recorder, catalog } = renderBuild();
    // The host reads a hidden option as "not found", never as an error.
    catalog.update(rows => rows.map(row => (row.id === RUNE_IDS.runeguard ? { ...row, placement: { campaignId: 1, hidden: true } } : row)));
    const stop = await openStop(user);

    expect(await stop.findByText(/No longer available: Runeguard was hidden or removed/)).toBeVisible();
    const confirm = stop.getByRole("button", { name: "Confirm Level 4" });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes[0].level).toBe(4);
    expect(recorder.saves[0].build.levels).toEqual([...runeguardTamsin.build.levels!, record(4, { method: "average", value: 7 })]);
    expect(recorder.saves[0].acquire).toBeUndefined();
  });

  test("a level that adds nothing has no summary and no row for it", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild({ sheet: reprojectSheet(sheet, { build: { ...sheet.build, pools: sheet.build.pools.map(pool => ({ ...pool, scaling: undefined })) } }) },
      [{ ...runeguard, references: runeguard.references.filter(entry => entry.level !== 4) }, runeSight, runeWard, runicSurge]);
    const stop = await openStop(user);
    await waitFor(() => expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeEnabled());
    expect(stop.queryByText(/^What this level adds/)).not.toBeInTheDocument();
    // Two rows: the class and the hit points.
    expect(stop.getAllByRole("listitem", { name: /\S/ })).toHaveLength(2);
    expect(stop.getByRole("listitem", { name: "Class for level 4" })).toBeVisible();
    expect(stop.getByRole("listitem", { name: "Hit points" })).toBeVisible();
  });

  test("O2: the Level stop offers no way to leave a line or a rule out", async () => {
    const user = userEvent.setup();
    renderBuild();
    const stop = await openStop(user);
    expect(stop.queryByRole("button", { name: /Leave something out|Set this rule aside|Skip .*for now/ })).not.toBeInTheDocument();
    expect(stop.queryByRole("checkbox", { name: /Runic Surge/ })).not.toBeInTheDocument();
  });

  test("a conflict keeps the answers, and the next Confirm sends them against the current build", async () => {
    const user = userEvent.setup();
    let first = true;
    const { recorder } = renderBuild({
      saveBuild: (change, current) => {
        if (!first) return saveLocally(current, change);
        first = false;
        return { kind: "conflict", sheet: reprojectSheet(current, { revisions: { ...current.revisions, build: 6 } }), reason: "The character has changed." };
      },
    }, withSubclass(4));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Stonebound\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
    await focusOn(user, stop, "Hit points");
    await user.click(stop.getByRole("radio", { name: "Roll" }));
    await user.type(stop.getByRole("spinbutton", { name: "Hit points rolled on a d12" }), "11");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));

    expect(await stop.findByText(/changed elsewhere/i)).toBeVisible();
    expect(subclassRow(stop).getByText("Stonebound")).toBeVisible();
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("spinbutton", { name: "Hit points rolled on a d12" })).toHaveValue(11);

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1]).toMatchObject({ expectedRevision: 6, entity: { hp: 19 } });
    expect(recorder.saves[1].build.classes[0].subclass).toMatchObject({ name: "Stonebound", catalogId: RUNE_IDS.stonebound });
    expect(recorder.saves[1].build.levels).toEqual([...runeguardTamsin.build.levels!, record(4, { method: "manual", value: 11 })]);
  });

  test("a custom class with a d20 Hit Die is added at level 1 with that die, and the record names it", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    expect(stop.queryByRole("button", { name: /Add a class/ })).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Gloomblade");
    await user.click(picker.getByRole("button", { name: "Custom: “Gloomblade”" }));

    await user.selectOptions(stop.getByRole("combobox", { name: "Hit Die" }), "20");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const { build, entity } = recorder.saves[0];
    expect(build.classes[1]).toMatchObject({ origin: { name: "Gloomblade" }, level: 1, hitDie: 20, rules: {} });
    expect(build.levels).toEqual([...runeguardTamsin.build.levels!, { level: 4, classId: build.classes[1].id, hp: { method: "average", value: 11 }, spells: [] }]);
    // d20 average 11 + CON 1.
    expect(entity).toEqual({ hp: 19 });
  });

  test("Wizard 1 taken as character level 4 gets the later-level average and roll options", async () => {
    const wizard: PcCatalogOptionDetail = { ...runeguard, id: 8812, name: "Wizard", references: [], choices: [], metadata: { hitDie: { count: 1, faces: 6 } } };
    const user = userEvent.setup();
    const { recorder } = renderBuild({}, [...runeguardCatalog(), wizard]);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    await user.click(await picker.findByRole("option", { name: /^Wizard\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Wizard" }));
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("radio", { name: "Average (4)" })).toBeChecked();
    expect(stop.getByRole("radio", { name: "Roll" })).toBeVisible();
    expect(stop.queryByRole("radio", { name: /Class maximum/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.levels?.at(-1)).toMatchObject({ level: 4, hp: { method: "average", value: 4 } });
  });

  test("another class taken for the level replaces Runeguard 3 → 4 and can be undone", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    const classRow = stop.getByRole("button", { name: "Class for level 4" });
    expect(classRow).toHaveAccessibleDescription("Done Runeguard 3 → 4");
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Gloomblade");
    await user.click(picker.getByRole("button", { name: "Custom: “Gloomblade”" }));
    expect(classRow).toHaveAccessibleDescription("Done Gloomblade 1 (new class)");

    await user.click(stop.getByRole("button", { name: "Undo new class" }));
    expect(classRow).toHaveAccessibleDescription("Done Runeguard 3 → 4");
    expect(stop.getByRole("radio", { name: "Runeguard 3 → 4" })).toBeChecked();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes).toMatchObject([{ id: RUNE_IDS.classId, level: 4 }]);
  });

  test.each([
    ["Monk", "XPHB", "WoW", "effect.monk=monk", "Monk"],
    ["Druid", "XPHB", "WoW", "effect.druid=XPHB", "Druid"],
    ["Druid", "WoW", "XPHB", "effect.druid=WoW", "Druid"],
    ["Wizard", "XPHB", "WoW", "effect.wizard=wizard", "Mage"],
    ["Mage", "WoW", "XPHB", "effect.wizard=mage", "Wizard"],
    ["Paladin", "XPHB", "WoW", "effect.paladin=paladin", "Paladin"],
    ["Paladin", "WoW", "XPHB", "effect.paladin=paladin", "Paladin"],
    ["Paladin", "XPHB", "WoW", "effect.paladin=paladin", "Death Knight"],
    ["Paladin", "WoW", "WoW", "effect.paladin=paladin", "Death Knight"],
    ["Death Knight", "WoW", "XPHB", "effect.paladin=deathKnight", "Paladin"],
    ["Death Knight", "WoW", "WoW", "effect.paladin=deathKnight", "Paladin"],
  ])("a %s from %s continues the same class without hiding an unrelated custom class", async (name, held, other, mark, alternative) => {
    const base = ready();
    const classes = base.build.classes.map(row => ({
      ...row, origin: { ...row.origin, name, book: held, applied: [mark] },
    }));
    const version = (id: number, source: string, origin: "imported" | "homebrew" = "imported"): PcCatalogOptionDetail =>
      ({ ...runeguard, id, source, origin, name: alternative, edition: "2024" });
    const user = userEvent.setup();
    renderBuild({ sheet: reprojectSheet(base, { build: { ...base.build, classes } }) }, [
      ...runeguardCatalog(), version(801, other), version(802, "Optional", "homebrew"),
    ]);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    const options = await picker.findAllByRole("option", { name: new RegExp(`^${alternative}\\b`) });
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Optional");
  });

  test.each([["TCE", "EFA"], ["EFA", "TCE"]])("a %s Artificer cannot take %s as a second class", async (held, other) => {
    const base = ready();
    const classes = base.build.classes.map(row => ({
      ...row, origin: { ...row.origin, name: "Artificer", book: held, applied: ["effect.artificer=printed"] },
    }));
    const option = (id: number, source: string, origin: "imported" | "homebrew"): PcCatalogOptionDetail =>
      ({ ...runeguard, id, source, origin, name: "Artificer", edition: source === "TCE" ? "2014" : "2024" });
    const user = userEvent.setup();
    renderBuild({ sheet: reprojectSheet(base, { build: { ...base.build, classes } }) }, [
      ...runeguardCatalog(), option(801, other, "imported"), option(802, "Optional", "homebrew"),
    ]);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    const options = await picker.findAllByRole("option", { name: /^Artificer\b/ });
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Optional");
  });

  test("a multiclass requirement is marked in the chooser and on the row, and a belt that meets it clears the mark", async () => {
    const barbarian: PcCatalogOptionDetail = {
      ...runeguard, id: 8800, name: "Barbarian", references: [], metadata: { hitDie: { count: 1, faces: 12 }, multiclassRequirements: [{ str: 13 }] },
    };
    const belt: PcInventoryRow = {
      rowId: "belt", name: "Belt of Giant Strength", quantity: 1, equipped: true,
      rules: { effects: [{ kind: "abilityScore", ability: "str", mode: "set", value: 21 }] },
    };
    const user = userEvent.setup();
    for (const [items, short] of [[[], true], [[belt], false], [[], true]] as const) {
      const sheet = ready();
      const view = renderBuild(
        { sheet: reprojectSheet(sheet, { entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, str: 12 } }, inventory: [...items] }) },
        [...runeguardCatalog(), barbarian],
      );
      const stop = await openStop(user);
      const classRow = stop.getByRole("button", { name: "Class for level 4" });
      await user.click(stop.getByRole("button", { name: "Change class…" }));
      const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
      const option = await picker.findByRole("option", { name: /^Barbarian\b/ });
      if (short) await waitFor(() => expect(option).toHaveTextContent("Prerequisite not met: needs Strength 13"));
      else expect(option).not.toHaveTextContent("Prerequisite");
      await user.click(option);
      await user.click(await picker.findByRole("button", { name: "Select Barbarian" }));
      await waitFor(() => expect(classRow).toHaveAccessibleDescription(/Barbarian 1 \(new class\)/));
      expect(stop.queryByText("Prerequisite not met: Barbarian needs Strength 13") !== null).toBe(short);
      if (short) expect(classRow).toHaveAccessibleDescription(/Prerequisite not met: Barbarian needs Strength 13$/);
      view.unmount();
    }
  });

  test("a current class short of its own requirement is said beside the other-class button, without a pick", async () => {
    const short: PcCatalogOptionDetail = { ...runeguard, metadata: { ...runeguard.metadata, multiclassRequirements: [{ str: 13 }, { dex: 13 }] } };
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild(
      { sheet: reprojectSheet(sheet, { entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, str: 12, dex: 12 } } }) },
      [short, ...runeguardCatalog().slice(1)],
    );
    const stop = await openStop(user);
    await focusOn(user, stop, "Class for level 4");
    expect(await stop.findByText("Prerequisite not met: Runeguard needs Strength 13 or Dexterity 13")).toBeVisible();
    expect(stop.getByRole("button", { name: "Take this level in another class…" })).toBeEnabled();
  });

  test.each([["Elf", true], ["Dwarf", false]])("a subclass for dwarves only is marked for a %s: %s", async (name, short) => {
    const species = catalogOption({ id: 8801, kind: "species", name, source: "XPHB", origin: "imported" });
    const restricted = { ...stonebound, metadata: { requiredSpecies: ["Dwarf"] } };
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild(
      { sheet: reprojectSheet(sheet, { build: { ...sheet.build, species: { name, catalogId: species.id, catalogRevision: 1, choices: [] } } }) },
      [...withSubclass().filter(option => option.id !== stonebound.id), restricted, species],
    );
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
    const option = await picker.findByRole("option", { name: /^Stonebound\b/ });
    if (short) await waitFor(() => expect(option).toHaveTextContent("Prerequisite not met: Dwarf only, unless the DM allows it"));
    await user.click(option);
    await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
    expect(subclassRow(stop).queryByText("Prerequisite not met: Dwarf only, unless the DM allows it") !== null).toBe(short);
  });

  test("the other-class chooser leaves out a class the character has; its radio takes the level back", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    const classRow = stop.getByRole("button", { name: "Class for level 4" });
    await user.click(stop.getByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    // The catalog's only class is the one the character has.
    expect(await picker.findByText("No options match.")).toBeVisible();
    expect(picker.queryByRole("option", { name: /^Runeguard\b/ })).not.toBeInTheDocument();
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Gloomblade");
    await user.click(picker.getByRole("button", { name: "Custom: “Gloomblade”" }));
    expect(classRow).toHaveAccessibleDescription("Done Gloomblade 1 (new class)");

    await focusOn(user, stop, "Class for level 4");
    await user.click(stop.getByRole("radio", { name: "Runeguard 3 → 4" }));
    expect(classRow).toHaveAccessibleDescription("Done Runeguard 3 → 4");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes).toMatchObject([{ id: RUNE_IDS.classId, level: 4 }]);
    expect(recorder.saves[0].build.classes).toHaveLength(1);
  });

  test("after a save whose answer was lost, levelling again needs a confirmation", async () => {
    const user = userEvent.setup();
    renderBuild({
      sheet: own(withGrantedLevel(runeguardTamsin, 6)),
      saveBuild: (change, current) => ({
        kind: "conflict", reason: "The character has changed.",
        sheet: reprojectSheet(current, { build: change.build, revisions: { ...current.revisions, build: current.revisions.build + 1 } }),
      }),
    });
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    expect(await stop.findByText(/already level 4/)).toBeVisible();
    expect(stop.getByRole("button", { name: "Confirm Level 5" })).toBeDisabled();
    await user.click(stop.getByRole("button", { name: "Level up again" }));
    expect(stop.getByRole("button", { name: "Confirm Level 5" })).toBeEnabled();

    // A second lost answer is caught as well.
    await user.click(stop.getByRole("button", { name: "Confirm Level 5" }));
    expect(await stop.findByText(/already level 5/)).toBeVisible();
    expect(stop.getByRole("button", { name: "Confirm Level 6" })).toBeDisabled();
  });
});

describe("who may take a level, and when", () => {
  test("without a grant there is no chip and Build has no Level stop; with one, the chip opens Build on it", async () => {
    const user = userEvent.setup();
    const { unmount } = renderBuild({ sheet: own(runeguardTamsin) });
    expect(screen.queryByRole("button", { name: /Level up/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Build" }));
    const track = await screen.findByRole("navigation", { name: "Build track" });
    for (const level of [1, 2, 3]) expect(within(track).getByRole("button", { name: `Level ${level}` })).toBeVisible();
    expect(screen.queryByRole("form", { name: /^Level / })).not.toBeInTheDocument();
    // The next level waits at the end of the track, with what it waits for, and cannot be opened.
    const last = within(track).getAllByRole("listitem").at(-1)!;
    expect(last).toHaveTextContent("Level 4");
    expect(last).toHaveTextContent("The GM grants it");
    expect(within(last).queryByRole("button")).not.toBeInTheDocument();
    unmount();

    renderBuild();
    expect(screen.getByRole("button", { name: "Level up" })).toBeVisible();
    await openStop(user);
    expect(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Level 4" })).toHaveAttribute("aria-current", "step");
  });

  test("a viewer who cannot edit the build sees no chip and no Confirm", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    renderBuild({ sheet: reprojectSheet(sheet, { context: { ...sheet.context, capabilities: { ...sheet.context.capabilities, editBuild: false } } }) });
    expect(screen.queryByRole("button", { name: /Level up/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(await screen.findByText(/Level 4 is available\. Only someone who can edit this build can take it\./)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Confirm Level/ })).not.toBeInTheDocument();
  });

  test("a GM grants the next level from Build, and the Level stop opens; a player has no such button", async () => {
    const user = userEvent.setup();
    const gmSheet = own(reprojectSheet(runeguardTamsin, { context: gmContext() }));
    const { recorder, unmount } = renderBuild({ sheet: gmSheet, role: "gm" });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(await screen.findByRole("button", { name: "Grant level 4" }));
    expect(await screen.findByRole("form", { name: "Level 4" })).toBeVisible();
    expect(recorder.runs).toEqual([{ kind: "grantLevel", level: 4, expected: { play: gmSheet.revisions.play } }]);
    expect(screen.queryByRole("button", { name: /^Grant level/ })).not.toBeInTheDocument();
    unmount();

    renderBuild({ sheet: own(runeguardTamsin) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });
    expect(screen.queryByRole("button", { name: /^Grant level/ })).not.toBeInTheDocument();
  });

  test("in a live encounter the stop leaves hit points to the encounter: no entity hit points, no hit points in the record", async () => {
    const user = userEvent.setup();
    // Neris: Wizard 4 / Warlock 2 by XP, with level 7 granted.
    const { recorder } = renderBuild({ sheet: own(withGrantedLevel(boundNeris, 7)) }, null);
    const stop = await openStop(user, 7);
    expect(stop.getByRole("button", { name: "Confirm Level 7" })).toBeDisabled();
    expect(stop.getByText("Choose a class to confirm this level.")).toBeVisible();
    expect(stop.queryByRole("button", { name: "Change class…" })).toBeNull();
    await user.click(stop.getByRole("radio", { name: /Wizard 4 → 5/ }));
    expect(stop.getByRole("button", { name: "Change class…" })).toBeEnabled();
    await focusOn(user, stop, "Hit points");
    expect(within(stop.getByRole("region", { name: "Hit points" })).getByText(/The encounter controls hit points/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 7" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toBeUndefined();
    expect(recorder.saves[0].build.levels).toEqual([...boundNeris.build.levels!, { level: 7, classId: NERIS_IDS.wizard, spells: [], rollOwed: true }]);
  });
});

describe("the subclass decision", () => {
  test("the class's own subclass level decides, not the lowest subclass row", async () => {
    const user = userEvent.setup();
    renderBuild({}, withSubclass(5));
    const stop = await openStop(user);
    await stop.findByText(/^What this level adds/);
    expect(stop.queryByRole("listitem", { name: /^Subclass/ })).not.toBeInTheDocument();
  });

  test("without the class's datum the lowest subclass row decides; left blank it confirms and the foot names the blank", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild({}, withSubclass());
    const stop = await openStop(user);
    const subclass = within(await stop.findByRole("listitem", { name: /^Subclass/ }));
    expect(subclass.getByText("Not chosen")).toBeVisible();
    expect(stop.getByText("1 choice left blank: it stays open on this stop")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes[0].subclass).toBeUndefined();
  });

  test("undoing another class gives back the subclass answers as they were: a choice, then a blank", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild({}, withSubclass());
    const stop = await openStop(user);
    const takeGloomblade = async () => {
      await focusOn(user, stop, "Class for level 4");
      await user.click(stop.getByRole("button", { name: "Change class…" }));
      const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
      await user.type(picker.getByRole("combobox", { name: "Search options" }), "Gloomblade");
      await user.click(picker.getByRole("button", { name: "Custom: “Gloomblade”" }));
      await user.click(stop.getByRole("button", { name: "Undo new class" }));
    };

    await stop.findByRole("listitem", { name: /^Subclass/ });
    await takeGloomblade();
    expect(subclassRow(stop).getByText("Not chosen")).toBeVisible();

    await user.click(subclassRow(stop).getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Stonebound\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
    await takeGloomblade();
    expect(subclassRow(stop).getByText("Stonebound")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes[0].subclass).toMatchObject({ name: "Stonebound" });
  });
});

describe("Build's two save models", () => {
  test("an unsaved Details change disables Confirm and says why; after Save it is enabled", async () => {
    const user = userEvent.setup();
    renderBuild();
    const stop = await openStop(user);
    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Training soon.");
    const track = within(screen.getByRole("navigation", { name: "Build track" }));
    await user.click(track.getByRole("button", { name: "Level 4" }));
    const confirm = stop.getByRole("button", { name: "Confirm Level 4" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription("Save or discard your changes under Details first.");

    await showDetails(user, "Basics");
    await user.click(details.getByRole("button", { name: "Save" }));
    expect(await details.findByText("Build saved.")).toBeVisible();
    await user.click(track.getByRole("button", { name: "Level 4" }));
    expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeEnabled();
  });

  test("a Details save on a build with level records, origin scores and custom notes sends them unchanged", async () => {
    const user = userEvent.setup();
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3)];
    const originScores = { method: "pointBuy" as const, base: { str: 8, dex: 12, con: 13, int: 15, wis: 10, cha: 10 } };
    const customNotes = [{ decision: "level:3:hp", kind: "typedValue" as const, label: "Typed hit points" }];
    const sheet = own(reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build, levels, originScores, customNotes } }));
    const { recorder } = renderBuild({ sheet });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByText("Edit by hand");
    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Training soon.");
    await user.click(details.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build).toMatchObject({ levels, originScores, customNotes });
    expect(recorder.saves[0].build.classes).toEqual(sheet.build.classes);
  });
});

test("a stop's answers survive closing Build; after Confirm the next stop starts fresh", async () => {
  const user = userEvent.setup();
  renderBuild({ sheet: own(withGrantedLevel(runeguardTamsin, 5)) }, withSubclass(4));
  let stop = await openStop(user);
  await user.click(stop.getByRole("button", { name: "Choose…" }));
  const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
  await user.click(await picker.findByRole("option", { name: /^Stonebound\b/ }));
  await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
  await focusOn(user, stop, "Hit points");
  await user.click(stop.getByRole("radio", { name: "Roll" }));
  await user.type(stop.getByRole("spinbutton", { name: "Hit points rolled on a d12" }), "9");

  await user.click(screen.getByRole("button", { name: "Back to sheet" }));
  expect(screen.queryByRole("form", { name: "Level 4" })).not.toBeInTheDocument();
  stop = await openStop(user);
  expect(subclassRow(stop).getByText("Stonebound")).toBeVisible();
  await focusOn(user, stop, "Hit points");
  expect(stop.getByRole("spinbutton", { name: "Hit points rolled on a d12" })).toHaveValue(9);

  await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
  await screen.findByRole("form", { name: "Level 5" });
  await user.click(screen.getByRole("button", { name: "Back to sheet" }));
  stop = await openStop(user, 5);
  await focusOn(user, stop, "Hit points");
  expect(stop.getByRole("radio", { name: /^Average/ })).toBeChecked();
  expect(stop.queryByRole("spinbutton")).not.toBeInTheDocument();
});

describe("Origin on the track", () => {
  test("Origin is the first stop; it opens from the track, and the next level opens again from its own stop", async () => {
    const user = userEvent.setup();
    renderBuild();
    await openStop(user);
    const track = within(screen.getByRole("navigation", { name: "Build track" }));
    expect(track.getAllByRole("listitem")[0]).toHaveTextContent("Origin");
    await user.click(track.getByRole("button", { name: "Origin" }));
    expect(await screen.findByRole("form", { name: "Origin" })).toBeVisible();
    expect(screen.queryByRole("form", { name: "Level 4" })).not.toBeInTheDocument();
    expect(track.getByRole("button", { name: "Origin" })).toHaveAttribute("aria-current", "step");
    await user.click(track.getByRole("button", { name: "Level 4" }));
    expect(await screen.findByRole("form", { name: "Level 4" })).toBeVisible();
  });

  test("O3, D17: a new character opens on Origin, its four open rows counted there as in the foot; its Confirm goes on to Level 1 with the class picker open", async () => {
    const user = userEvent.setup();
    const sheet = own(newPc);
    expect([sheet.build.classes.length, sheet.build.background, sheet.build.species, sheet.build.originScores]).toEqual([0, undefined, undefined, undefined]);
    const { recorder } = renderBuild({ sheet });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    const track = within(screen.getByRole("navigation", { name: "Build track" }));
    // Background, Species, Languages and Ability scores: the track and the foot count the same rows.
    expect(track.getByRole("button", { name: "Origin" })).toHaveAccessibleDescription("4 open");
    expect(stop.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Languages" }));
    await user.click(stop.getByRole("button", { name: /^Dwarvish/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const level = within(await screen.findByRole("form", { name: "Level 1" }));
    expect(await level.findByRole("region", { name: "Choose a class" })).toBeVisible();
    // No class is confirmed yet, so the mode bar shows no Level effect.
    expect(screen.queryByText("Level", { selector: "dt" })).not.toBeInTheDocument();
  });

  test("the chip says Start at Origin while a new character's Origin is untouched, and Choose a class after", async () => {
    const sheet = own(newPc);
    const { unmount } = renderBuild({ sheet });
    // Its name adds what is open (D17): Background, Species, Languages and Ability scores.
    expect(await screen.findByRole("button", { name: "Start at Origin, 4 open" })).toBeVisible();
    unmount();
    renderBuild({ sheet: reprojectSheet(sheet, { build: { ...sheet.build, background: { name: "Lamplighter" } } }) });
    expect(await screen.findByRole("button", { name: /^Choose a class/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Start at Origin/ })).not.toBeInTheDocument();
  });

  test("a character with a class and a level to take opens on that level, as before", async () => {
    const user = userEvent.setup();
    renderBuild();
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(await screen.findByRole("form", { name: "Level 4" })).toBeVisible();
  });

  test("Origin is finished once it has a background, a species and scores; until then the track counts its open rows (D17)", async () => {
    const user = userEvent.setup();
    const sheet = own(newPc);
    renderBuild({ sheet: reprojectSheet(sheet, { build: { ...sheet.build, background: { name: "Lamplighter" }, species: { name: "Gnomeling" } } }) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const origin = within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Origin" });
    // The typed background's four parts, Languages and Ability scores.
    await waitFor(() => expect(origin).toHaveAccessibleDescription(/\b6 open\b/));
    expect(origin).not.toHaveAccessibleDescription(/Not finished/);
  });

  test("p4e-R7: a character from before origin scores, with a class level, a background and a species, is not marked unfinished", async () => {
    const user = userEvent.setup();
    const sheet = own(runeguardTamsin);
    renderBuild({ sheet: reprojectSheet(sheet, { build: { ...sheet.build, background: { name: "Lamplighter" }, species: { name: "Gnomeling" }, originScores: undefined } }) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const origin = within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Origin" });
    await screen.findByRole("form", { name: "Origin" });
    expect(origin).not.toHaveAccessibleDescription(/Not finished/);
  });

  test("without a level to take, Build opens on Origin", async () => {
    const user = userEvent.setup();
    renderBuild({ sheet: own(runeguardTamsin) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(await screen.findByRole("form", { name: "Origin" })).toBeVisible();
  });
});

describe("an origin feature's choices stay at Origin (F2)", () => {
  /** A background that gives Magic Initiate, whose spell list and spell are its own choices, and asks Acolyte's increases. */
  const acolyteIncreases = catalogOptions().find(option => option.id === CATALOG_IDS.acolyte)?.choices ?? [];
  const hedgeScholar: PcCatalogOptionDetail = {
    id: 90, kind: "background", name: "Hedge Scholar", source: "IRONVALE", origin: "homebrew", sections: [{ text: "Self-taught in the old ways." }], metadata: {},
    choices: acolyteIncreases,
    references: [{ relation: "grant", option: { id: CATALOG_IDS.magicInitiate, kind: "feat", name: "Magic Initiate", source: "XPHB", origin: "imported" } }],
  };
  const initiate = {
    id: "feature-initiate" as PcBuild["features"][number]["id"], name: "Magic Initiate", category: "feat" as const, choices: [], paragraphs: [],
    source: { name: "Magic Initiate", book: "XPHB", catalogId: CATALOG_IDS.magicInitiate },
  };
  const scholar = () => {
    const sheet = own(runeguardTamsin);
    return reprojectSheet(sheet, { build: {
      ...sheet.build, background: { name: "Hedge Scholar", catalogId: 90, choices: [] }, species: { name: "Gnomeling" }, features: [...sheet.build.features, initiate],
    } });
  };

  test("p4-U3: Magic Initiate's open choices from a held background are rows on Origin, counted open there", async () => {
    const user = userEvent.setup();
    renderBuild({ sheet: scholar() }, [...runeguardCatalog(), ...catalogOptions(), hedgeScholar]);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(await stop.findByRole("button", { name: /Spell list/ })).toBeVisible();
    const origin = within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Origin" });
    expect(origin).toHaveAccessibleDescription(/open/);

    await user.click(stop.getByRole("button", { name: /Spell list/ }));
    await user.click(await stop.findByRole("button", { name: /^Magic Initiate \(Druid\)/ }));
    expect(stop.getByRole("button", { name: /Spell list/ })).toHaveAccessibleDescription(/^Done/);
  });

  test("N10: a reopened Origin shows what its background and its feat were answered with", async () => {
    const user = userEvent.setup();
    const sheet = scholar();
    const answered = { ...initiate, choices: [{ key: "list", selections: [{ key: "druid", label: "Magic Initiate (Druid)", catalogId: CATALOG_IDS.initiateDruid }] }] };
    const build = { ...sheet.build, background: { name: "Hedge Scholar", catalogId: 90, applied: ["choice.abilities.int", "choice.abilities.wis"], choices: [] },
      features: [...sheet.build.features.filter(feature => feature.id !== initiate.id), answered] };
    renderBuild({ sheet: reprojectSheet(sheet, { build }) }, [...runeguardCatalog(), ...catalogOptions(), hedgeScholar]);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(await stop.findByRole("button", { name: "Ability score increases" })).toHaveAccessibleDescription("Done INT +2, WIS +1");
    expect(stop.getByRole("button", { name: "Spell list" })).toHaveAccessibleDescription("Done Magic Initiate (Druid)");
  });
});

describe("Details at the rail's foot", () => {
  test("it starts collapsed; it opens by itself for a section; collapsing it while one is shown brings back the stop and keeps the draft", async () => {
    const user = userEvent.setup();
    renderBuild();
    const stop = await openStop(user);
    const box = detailsSummary().parentElement;
    expect(box).not.toHaveAttribute("open");
    const details = await showDetails(user, "Basics");
    expect(box).toHaveAttribute("open");
    expect(detailsSummary()).not.toHaveAttribute("aria-disabled");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Soon.");
    // Collapsing while the section is shown hides it, as a stop on the track does; nothing is asked.
    await user.click(detailsSummary());
    expect(box).not.toHaveAttribute("open");
    expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeDisabled();
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(detailsSummary()).toHaveFocus();
    expect(detailsSummary()).toHaveTextContent("Unsaved changes or a problem to fix");
    // Opening it again shows the list with no section; the entry still holds the typed text.
    await user.click(detailsSummary());
    expect(box).toHaveAttribute("open");
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
    const again = await showDetails(user, "Basics");
    expect(again.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Soon.");
  });

  test("its sections are entries; choosing one shows it in place of the stop, and a stop on the track brings the stop back", async () => {
    const user = userEvent.setup();
    renderBuild();
    const stop = await openStop(user);
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
    const nav = await detailsNav(user);
    expect(nav.getAllByRole("button").map(button => button.textContent)).toEqual(
      ["Basics", "Senses and defenses", "Proficiencies and languages", "Overrides"],
    );
    // Details has no Origins or Ability scores: the Origin stop owns them.
    expect(nav.queryByRole("button", { name: /Origin|Ability/ })).not.toBeInTheDocument();

    const details = await showDetails(user, "Basics");
    expect(nav.getByRole("button", { name: "Basics" })).toHaveAttribute("aria-current", "true");
    expect(details.getByLabelText("Maximum HP")).toBeVisible();
    expect(details.queryByRole("textbox", { name: "Resistances" })).not.toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Level 4" })).not.toBeInTheDocument();
    // The bar shows the character as it is while no stop is open.
    expect(screen.getByLabelText("Now")).toHaveTextContent("Level3");

    await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Level 4" }));
    expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeVisible();
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
  });

  test("editing a field marks its entry; Save sends one request with the whole draft and clears the mark", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    await openStop(user);
    const details = await showDetails(user, "Basics");
    const nav = within(screen.getByRole("navigation", { name: "Details" }));
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Soon.");
    expect(nav.getByRole("button", { name: "Basics" })).toHaveAccessibleDescription("Unsaved changes or a problem to fix");
    expect(nav.getByRole("button", { name: "Senses and defenses" })).not.toHaveAccessibleDescription();
    // Another section is one draft with it: the change waits there and is saved with it.
    await showDetails(user, "Senses and defenses");
    expect(details.getByText("Unsaved changes in Basics.")).toBeVisible();
    await user.click(details.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.progressionNotes).toBe("Soon.");
    await waitFor(() => expect(nav.getByRole("button", { name: "Basics" })).not.toHaveAccessibleDescription());
  });

  test("Details' Close with nothing unsaved returns to the open stop, with focus on the section's entry (X29)", async () => {
    const user = userEvent.setup();
    renderBuild();
    const stop = await openStop(user);
    const details = await showDetails(user, "Basics");
    expect(stop.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
    await user.click(details.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("form", { name: "Level 4" })).toBeVisible();
    expect(screen.getByRole("article", { name: /build$/ })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Details" })).getByRole("button", { name: "Basics" })).toHaveFocus();
  });

  test("Back to sheet with unsaved Details asks beside it, and Keep editing returns focus there", async () => {
    const user = userEvent.setup();
    renderBuild();
    await openStop(user);
    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Soon.");

    const back = screen.getByRole("button", { name: "Back to sheet" });
    await user.click(back);
    const prompt = screen.getByRole("group", { name: "Discard unsaved build changes?" });
    expect(back.parentElement).toContainElement(prompt);
    expect(details.queryByRole("group", { name: "Discard unsaved build changes?" })).not.toBeInTheDocument();
    expect(within(prompt).getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await user.click(within(prompt).getByRole("button", { name: "Keep editing" }));
    expect(back).toHaveFocus();
    expect(details.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Soon.");

    // Details' own Cancel asks above its foot bar.
    await user.click(details.getByRole("button", { name: "Cancel" }));
    expect(details.getByRole("group", { name: "Discard unsaved build changes?" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(details.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  test("a link followed with unsaved Details asks in the same place, and Discard goes on", async () => {
    const user = userEvent.setup();
    const leaveGuard = createRef<LeaveGuard | null>();
    renderBuild({}, runeguardCatalog(), leaveGuard);
    await openStop(user);
    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Soon.");

    const onLeave = vi.fn();
    act(() => void leaveGuard.current?.(onLeave, () => {}));
    const prompt = screen.getByRole("group", { name: "Discard unsaved build changes?" });
    expect(screen.getByRole("button", { name: "Back to sheet" }).parentElement).toContainElement(prompt);
    await user.click(within(prompt).getByRole("button", { name: "Discard changes" }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
  });
});

describe("Build is a mode of the sheet", () => {
  test("the sheet's header stays with Back to sheet; the bar says what the open Level stop changes", async () => {
    const user = userEvent.setup();
    renderBuild();
    await openStop(user);
    expect(screen.getByRole("heading", { level: 2, name: "Tamsin Reed" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Back to sheet" })).toBeVisible();
    const bar = screen.getByLabelText("After this stop");
    expect(within(bar).getByText("Level").nextElementSibling).toHaveTextContent("3 → 4");
    expect(within(bar).getByText("Max HP").nextElementSibling).toHaveTextContent("7 → 15");
  });

  test("Choose… on the subclass row draws the picker in the decision's panel with focus in its search; picking returns focus to the row", async () => {
    const user = userEvent.setup();
    renderBuild({}, withSubclass(4));
    const stop = await openStop(user);
    // The subclass is the stop's first open decision, so it is in focus.
    const row = stop.getByRole("button", { name: /^Subclass/ });
    expect(row).toHaveAttribute("aria-current", "true");
    await user.click(subclassRow(stop).getByRole("button", { name: "Choose…" }));
    const panel = stop.getByRole("region", { name: /^Subclass/ });
    const picker = within(within(panel).getByRole("region", { name: "Choose Runeguard subclass" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(picker.getByRole("combobox", { name: "Search options" })).toHaveFocus();
    await user.click(await picker.findByRole("option", { name: /^Stonebound\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
    await waitFor(() => expect(row).toHaveFocus());
    expect(subclassRow(stop).getByText("Stonebound")).toBeVisible();
  });

  test("Enter in a field of the picker in the decision's panel does not confirm the stop", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild({}, withSubclass(4));
    const stop = await openStop(user);
    await user.click(subclassRow(stop).getByRole("button", { name: "Choose…" }));
    const picker = within(stop.getByRole("region", { name: "Choose Runeguard subclass" }));
    await user.type(picker.getByRole("textbox", { name: "Source" }), "PHB{Enter}");
    expect(picker.getByRole("textbox", { name: "Source" })).toHaveValue("PHB");
    expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeEnabled();
    expect(recorder.saves).toHaveLength(0);
  });
});

test.each(["lost", "shared", "hidden", "unread"])("two changed picks name only their own losses with %s benefits", async kind => {
  const user = userEvent.setup();
  const base = own(runeguardTamsin);
  const entry = base.build.classes[0];
  const choices = ["Invocation", "Style"].map(label => ({ kind: "optionalFeature" as const, key: label, label, level: 2, count: 1, filter: { families: ["EI"] } }));
  const options = ["Old Invocation", "Old Style", "New Invocation", "New Style"].map((name, i) =>
    catalogOption({ id: 801 + i, name, kind: "optionalFeature", source: "IRONVALE", origin: "homebrew", families: ["EI"] }));
  const fire = 'trait.{"kind":"defense","category":"resistances","value":"fire"}';
  const marks = [fire, 'trait.{"kind":"sense","sense":"blindsight","distance":10,"mode":"absolute"}', "speed.swim.30", "claim.armor:heavy"];
  const held = choices.map(({ key }, i): PcFeature => ({
    id: `pick-${i}` as PcFeatureId, name: options[i].name, category: "class", paragraphs: [], choices: [],
    source: { name: options[i].name, catalogId: options[i].id, applied: i ? marks : [] }, from: { ref: `class:${entry.id}`, choice: key },
  }));
  const extra: PcFeature = { id: "other" as PcFeatureId, name: "Other", category: "class", paragraphs: [], choices: [],
    source: { name: "Other", ...kind === "unread" ? { catalogId: 999 } : {}, ...kind === "shared" ? { applied: [fire] } : {} } };
  const saved = choices.map(({ key }, i) => ({ key, selections: [{ key: "pick-1", label: options[i].name, catalogId: options[i].id }] }));
  const sheet = reprojectSheet(base, {
    entity: { ...base.entity, speeds: { walk: 30, swim: 30 }, senses: ["blindsight 10 ft."], resistances: [{ damageType: "fire" }] },
    build: { ...base.build, classes: [{ ...entry, origin: { ...entry.origin, choices: saved } }],
      training: { ...base.build.training, armor: ["Heavy"] }, features: [...base.build.features, ...held, extra] },
  });
  if (kind === "hidden") sheet.catalogStates = { [`feature:${extra.id}`]: "current" as const };
  renderBuild({ sheet }, [{ ...runeguard, choices }, runeSight, runeWard, runicSurge, ...options]);
  await user.click(screen.getByRole("button", { name: "Build" }));
  await user.click(await screen.findByRole("button", { name: "Level 2" }));
  const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
  for (const { label } of choices) {
    await user.click(await stop.findByRole("button", { name: label }));
    await user.click(await stop.findByRole("checkbox", { name: `New ${label}` }));
  }
  const note = await stop.findByText(/Saving removes: Old Style/);
  expect(note).not.toHaveTextContent("Old Invocation");
  if (kind === "hidden") expect(note).toHaveTextContent("Saving removes: Old Style. Checked on save: Heavy proficiency");
  else if (kind === "unread") expect(note).toHaveTextContent("Checked on save: Proficiencies");
  else {
    expect(note).toHaveTextContent("Blindsight 10 ft.");
    expect(note).toHaveTextContent("Swim speed 30 ft.");
    if (kind === "shared") expect(note).not.toHaveTextContent("Fire resistance");
    else expect(note).toHaveTextContent("Fire resistance");
  }
  await user.click(stop.getByRole("button", { name: "Invocation" }));
  expect(await stop.findByText("Saving removes: Old Invocation.")).toBeVisible();
});

test.each(["spells", "feat", "hidden"])("replacing an invocation previews its %s before saving", async kind => {
  const user = userEvent.setup();
  const base = own(runeguardTamsin);
  const entry = base.build.classes[0];
  const choice = { kind: "optionalFeature" as const, key: "invocations", label: "Invocation", level: 2, count: 1, filter: { families: ["EI"] } };
  const [old, next] = [kind === "feat" ? "Lessons of the First Ones" : "Pact of the Tome", "Armor of Shadows"].map((name, index) =>
    catalogOption({ id: 801 + index, name, kind: "optionalFeature", source: "IRONVALE", origin: "homebrew", families: ["EI"] }));
  const skilled = catalogOption({ id: 803, name: "Skilled", kind: "feat", source: "IRONVALE", origin: "homebrew" });
  const link = kind === "hidden" ? {} : { catalogId: old.id };
  const held: PcFeature = { id: "invocation" as PcFeatureId, name: old.name, category: "class", paragraphs: [old.name], choices: [],
    source: { name: old.name, ...link }, from: { ref: `class:${entry.id}`, choice: choice.key } };
  const feat: PcFeature = { id: "skilled" as PcFeatureId, name: skilled.name, category: "feat", paragraphs: [], choices: [],
    source: { name: skilled.name, catalogId: skilled.id, applied: ["claim.skill:arcana", "claim.skill:history"] },
    from: { ref: `feature:${held.id}`, choice: "feat" } };
  const spells = ["Acid Splash", "Blade Ward", "Chill Touch", "Alarm", "Comprehend Languages"];
  const sheet = reprojectSheet(base, { build: {
    ...base.build, classes: [{ ...entry, origin: { ...entry.origin, choices: [{ key: choice.key, selections: [{ key: "pick-1", label: old.name, ...link }] }] } }],
    features: [...base.build.features, held, ...kind === "feat" ? [feat] : []],
    skills: { arcana: { rank: "proficient" }, history: { rank: "proficient" } },
    spellSources: kind === "feat" ? [] : [{ id: "book" as PcSpellSourceId, featureId: held.id, origin: held.source,
      spells: spells.map((name, i) => ({ id: `spell-${i}` as PcSpellId, name, level: i < 3 ? 0 : 1, availability: "learned" })) }],
  } });
  if (kind === "hidden") sheet.catalogStates = { [`feature:${held.id}`]: "current" as const };
  renderBuild({ sheet }, [{ ...runeguard, choices: [choice] }, runeSight, runeWard, runicSurge, skilled, next, ...kind === "hidden" ? [] : [old]]);
  await user.click(screen.getByRole("button", { name: "Build" }));
  await user.click(await screen.findByRole("button", { name: "Level 2" }));
  const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
  await user.click(await stop.findByRole("button", { name: "Invocation" }));
  await user.click(await stop.findByRole("checkbox", { name: next.name }));
  if (kind === "hidden") {
    expect(await stop.findByText("Checked on save: Pact of the Tome.")).toBeVisible();
    expect(stop.queryByText(/Saving removes/)).toBeNull();
  } else {
    const note = await stop.findByText(/Saving removes/);
    for (const name of [old.name, ...kind === "feat" ? ["Skilled", "Arcana proficiency", "History proficiency"] : spells]) expect(note).toHaveTextContent(name);
  }
  expect(stop.getByRole("button", { name: "Save answers" })).toBeEnabled();
});

test.each([
  { multi: false, outcome: "can be replaced, cleared and picked again" },
  { multi: true, outcome: "keeps custom text and the other selected invocation on replacement" },
])("a recorded invocation $outcome", async ({ multi }) => {
  const user = userEvent.setup();
  const [original, replacement, earlier, retained] = ["Stone Step", "Cloud Step", "Wind Step", "Fire Step"].map((name, index) =>
    catalogOption({ id: 801 + index, name, kind: "optionalFeature", source: "IRONVALE", origin: "homebrew", families: ["EI"] }));
  const choices = [1, 2].map(level => ({
    kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Invocation", level, count: multi && level === 2 ? 2 : 1, filter: { families: ["EI"] },
  }));
  const options = [{ ...runeguard, choices }, runeSight, runeWard, runicSurge, original, replacement, earlier, retained];
  const byId = new Map(options.map(option => [option.id, option]));
  const base = own(runeguardTamsin);
  const entry = base.build.classes[0];
  const held = (multi ? [earlier, original, retained] : [earlier, original]).map(({ name, id }, index): PcFeature => ({
    id: `invocation-${id}` as PcFeature["id"], name, category: "class", paragraphs: [name], choices: [],
    source: { name, catalogId: id, book: "IRONVALE", catalogRevision: 1 }, from: { ref: `class:${entry.id}`, choice: choices[index === 0 ? 0 : 1].key },
  }));
  if (multi) {
    held[1] = { ...held[1], paragraphs: ["My version"], sourceParagraphs: [original.name] };
  }
  const stored = choices.map(({ key }) => ({
    key, selections: held.filter(row => row.from?.choice === key).map(({ name, source }) =>
      ({ key: `new-${source.catalogId}`, label: name, catalogId: source.catalogId })),
  }));
  let sheet = reprojectSheet(base, { build: {
    ...base.build, classes: [{ ...entry, origin: { ...entry.origin, choices: stored } }], features: [...base.build.features, ...held],
  } });
  for (const [before, after] of [[original, replacement], [replacement, undefined], [undefined, original]] as const) {
    const { recorder, unmount } = renderBuild({ sheet }, options);
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(await screen.findByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    await user.click(await stop.findByRole("button", { name: "Invocation" }));
    if (before) expect(await stop.findByRole("checkbox", { name: before.name })).toBeChecked();
    if (multi) await user.click(stop.getByRole("checkbox", { name: original.name }));
    await user.click(await stop.findByRole("checkbox", { name: (after ?? replacement).name }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const build = acquireAsServer(save.build, sheet.entity, save.acquire ?? [], byId);
    expect(build.features).toContainEqual(held[0]);
    if (multi) {
      // The replaced pick's text is the player's own: it stays, no longer as the choice's pick.
      const kept = { ...held[1] };
      delete kept.from;
      expect(build.features).toEqual(expect.arrayContaining([kept, held[2]]));
    }
    const expected = multi ? [retained.id, replacement.id] : after ? [after.id] : [];
    expect(build.features.filter(row => row.from?.choice === choices[1].key && !row.sourceParagraphs)
      .map(row => row.source.catalogId)).toEqual(expected);
    expect(build.classes[0].origin.choices?.find(row => row.key === choices[1].key)?.selections.map(row => row.catalogId) ?? [])
      .toEqual(expected);
    sheet = reprojectSheet(sheet, { build });
    unmount();
    if (multi) break;
  }
});

describe("a partly answered background choice reopens with what it holds (F2-R1)", () => {
  test("Origin keeps the half answer picked, marks the background's own skill held, and closes at two", async () => {
    const user = userEvent.setup();
    const wanderer: PcCatalogOptionDetail = {
      id: 91, kind: "background", name: "Wanderer", source: "IRONVALE", origin: "homebrew", sections: [{ text: "Long roads." }],
      metadata: { proficiencies: [{ kind: "skill", value: "history", label: "History" }] }, references: [],
      choices: [{ kind: "skill", key: "roads", label: "Road skills", count: 2,
        values: ["athletics", "history", "insight", "survival"].map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })) }],
    };
    const base = own(runeguardTamsin);
    // Saved with History (the background's own) and Athletics, the one pick made of two.
    const sheet = reprojectSheet(base, { build: {
      ...base.build, background: { name: "Wanderer", catalogId: 91, choices: [{ key: "roads", selections: [{ key: "athletics", label: "Athletics" }] }] }, species: { name: "Gnomeling" },
      skills: { athletics: { rank: "proficient" }, history: { rank: "proficient" } },
    } });
    const { recorder } = renderBuild({ sheet }, [...runeguardCatalog(), wanderer]);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(await stop.findByRole("button", { name: "Road skills" })).toHaveAccessibleDescription("To choose Athletics · 1 of 2");
    await user.click(stop.getByRole("button", { name: "Road skills" }));
    const chooser = within(stop.getByRole("region", { name: "Road skills" }));
    expect(chooser.getByRole("button", { name: /^Athletics/ })).toHaveAttribute("aria-pressed", "true");
    expect(chooser.getByRole("button", { name: /^History.*Already proficient/ })).toBeDisabled();
    await user.click(chooser.getByRole("button", { name: /^Survival/ }));
    expect(stop.getByRole("button", { name: "Road skills" })).toHaveAccessibleDescription("Done Athletics, Survival · 2 of 2");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: 91, selections: [{ key: "roads", selections: [{ key: "athletics", label: "Athletics" }, { key: "survival", label: "Survival" }] }],
      keys: ["91:skill:choice.roads.survival"],
    }]);
  });
});

describe("cleanup from earlier steps", () => {
  test("C1: a blank choice of the new level does not block Confirm, and the save carries no selections for it", async () => {
    const user = userEvent.setup();
    const lore = { key: "rune-lore", label: "Rune lore", kind: "skill" as const, count: 1, level: 4, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] };
    const { recorder } = renderBuild({}, [{ ...runeguard, choices: [lore] }, runeSight, runeWard, runicSurge]);
    const stop = await openStop(user);
    expect(await stop.findByRole("button", { name: "Rune lore" })).toHaveAccessibleDescription("To choose Not chosen");
    expect(stop.queryByRole("region", { name: "Choices at this level" })).not.toBeInTheDocument();
    expect(stop.getByText("1 choice left blank: it stays open on this stop")).toBeVisible();
    expect(stop.queryByRole("button", { name: /Skip/ })).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [request] = recorder.saves[0].acquire ?? [];
    expect(request).not.toHaveProperty("selections");
    expect(request.keys.some(key => key.includes("choice.rune-lore"))).toBe(false);
  });

  test("X35: at a later Level stop the class's level-1 choice is offered only while the class has not stored its answer", async () => {
    const user = userEvent.setup();
    const skills = {
      key: "skills", label: "Choose skill proficiencies", kind: "skill" as const, count: 2,
      values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
    };
    const catalog = [{ ...runeguard, choices: [skills] }, runeSight, runeWard, runicSurge];
    // Built through the stops: levels 1–3 recorded, and the level-1 skills taken.
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const answered = ready();
    const stored = [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "religion", label: "Religion" }] }];
    const built = reprojectSheet(answered, { build: {
      ...answered.build, levels, skills: { ...answered.build.skills, athletics: { rank: "proficient" }, religion: { rank: "proficient" } },
      classes: answered.build.classes.map(entry => entry.origin.catalogId === undefined ? entry : { ...entry, origin: { ...entry.origin, choices: stored } }),
    } });
    const { unmount } = renderBuild({ sheet: built }, catalog);
    let stop = await openStop(user);
    await stop.findByText(/^What this level adds/);
    expect(stop.queryByRole("button", { name: /Choose skill proficiencies/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();
    unmount();

    // Skipped at level 1: it is still open, so the Level stop offers it again.
    renderBuild({ sheet: own(reprojectSheet(built, { build: { ...built.build, skills: answered.build.skills, classes: answered.build.classes } })) }, catalog);
    stop = await openStop(user);
    // Named with the level that asked it, after this level's own rows.
    expect(await stop.findByRole("button", { name: "Level 1 · Runeguard · Skill proficiencies (2)" })).toBeVisible();
  });

  test("the answer the class's casting follows can be changed on its finished level", async () => {
    const user = userEvent.setup();
    const branch = (alternativeId: string) => ({ groupId: "role", alternativeId });
    const spellcasting = {
      progression: "half" as const, preparation: "known" as const,
      abilityBranches: [{ ability: "int" as const, branch: branch("mage") }, { ability: "wis" as const, branch: branch("healer") }],
    };
    const metadata = {
      ...runeguard.metadata, spellcasting,
      groups: [{ id: "role", label: "Choose a role", alternatives: [{ id: "mage", label: "Mage", textOnly: true as const }, { id: "healer", label: "Healer", textOnly: true as const }] }],
    };
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    const stored = [{ key: "branch.role", selections: [{ key: "mage", label: "Mage" }] }];
    const { recorder } = renderBuild({ sheet: reprojectSheet(base, { build: {
      ...base.build, levels,
      classes: base.build.classes.map(entry => ({ ...entry, rules: { ...entry.rules, spellcasting }, origin: { ...entry.origin, choices: stored } })),
    } }) }, [{ ...runeguard, metadata }, runeSight, runeWard, runicSurge]);
    await openStop(user);
    await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Level 1\b/ }));
    const stop = within(await screen.findByRole("form", { name: /Level 1/ }));
    await user.click(await stop.findByRole("button", { name: /Choose a role/ }));
    await user.click(stop.getByRole("button", { name: "Healer", pressed: false }));
    await user.click(stop.getByRole("button", { name: /^(Confirm|Save)/ }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toMatchObject([{ optionId: RUNE_IDS.runeguard, selections: [{ key: "branch.role", selections: [{ key: "healer" }] }] }]);
  });

  test("an answered printed feature or its replacement is changed in place, says what it removes, and names no hidden side", async () => {
    const user = userEvent.setup();
    const side = (alternativeId: string, option: typeof runeSight) => ({ key: `replaces-sight-${alternativeId}`, label: option.name, kind: "catalog" as const,
      count: 1, level: 1, options: [{ id: option.id, kind: option.kind, name: option.name, source: option.source, origin: option.origin }],
      branch: { groupId: "replaces-sight", alternativeId } });
    const metadata = { ...runeguard.metadata, groups: [{ id: "replaces-sight", label: "Rune Sight", printed: "printed", level: 1,
      alternatives: [{ id: "printed", label: "Rune Sight" }, { id: "replacement", label: "Rune Ward" }] }] };
    const paired = { ...runeguard, metadata, references: runeguard.references.filter(({ option }) => option.id !== runeSight.id && option.id !== runeWard.id),
      choices: [...runeguard.choices, side("printed", runeSight), side("replacement", runeWard)] };
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    const held = (answer: string, option: typeof runeSight) => reprojectSheet(base, { build: { ...base.build, levels,
      classes: base.build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, choices: [{ key: "branch.replaces-sight", selections: [{ key: answer, label: option.name }] }] } })),
      features: [...base.build.features, { id: "sight" as PcFeatureId, name: option.name, category: "class", source: { name: option.name, catalogId: option.id },
        classId: base.build.classes[0].id, level: 1, from: { ref: `class:${base.build.classes[0].id}`, choice: `replaces-sight-${answer}` }, choices: [], paragraphs: [] }],
    } });
    const open = async () => {
      await openStop(user);
      await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Level 1\b/ }));
      const stop = within(await screen.findByRole("form", { name: /Level 1/ }));
      await user.click(await stop.findByRole("button", { name: /Rune Sight or its replacement/ }));
      return stop;
    };

    const { recorder, unmount } = renderBuild({ sheet: held("printed", runeSight) }, [paired, runeSight, runeWard, runicSurge]);
    const stop = await open();
    await user.click(stop.getByRole("button", { name: "Rune Ward", pressed: false }));
    expect(await stop.findByText("Saving removes: Rune Sight.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: /^(Confirm|Save)/ }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toMatchObject([{ optionId: paired.id, selections: [{ key: "branch.replaces-sight", selections: [{ key: "replacement" }] }] }]);
    unmount();

    // The saved replacement is hidden from the player: its target is not sent, and the printed side is all there is to take.
    renderBuild({ sheet: held("replacement", runeWard) }, [{ ...paired, choices: [...runeguard.choices, side("printed", runeSight), { ...side("replacement", runeWard), options: [] }] }, runeSight, runicSurge]);
    const hidden = await open();
    expect(hidden.getByRole("button", { name: "Rune Sight", pressed: false })).toBeVisible();
    expect(hidden.queryByRole("button", { name: "Rune Ward" })).toBeNull();
    expect(hidden.getByRole("button", { name: /Rune Sight or its replacement/ })).toHaveTextContent("Its replacement");
    expect(hidden.queryByText(/Rune Ward/)).toBeNull();
  });

  test("the earlier group includes unfinished Origin languages and scores, outside the level footer", async () => {
    const user = userEvent.setup();
    const sheet = ready();
    const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    renderBuild({ sheet: reprojectSheet(sheet, {
      entity: { ...sheet.entity, abilityScores: scores },
      build: { ...sheet.build, originScores: undefined, training: { ...sheet.build.training, languages: [] } },
    }) });
    const stop = await openStop(user);
    expect(stop.getByRole("heading", { name: "From earlier levels" })).toBeVisible();
    for (const label of ["Languages", "Ability scores"]) expect(stop.getByRole("button", { name: `Origin · ${label}` })).toBeVisible();
    expect(stop.queryByText(/left blank/)).toBeNull();
  });

  test("more than three open choices from earlier levels wait behind one row that opens them", async () => {
    const user = userEvent.setup();
    const pick = (key: string, label: string, values: string[]) =>
      ({ key, label, kind: "skill" as const, count: 1, values: values.map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })) });
    const choices = [
      pick("first", "First knack", ["stealth"]), pick("second", "Second knack", ["survival"]),
      pick("third", "Third knack", ["nature"]), pick("fourth", "Fourth knack", ["performance"]),
    ];
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    renderBuild({ sheet: reprojectSheet(base, { build: { ...base.build, levels } }) }, [{ ...runeguard, choices }, runeSight, runeWard, runicSurge]);
    const stop = await openStop(user);
    expect(stop.getByRole("heading", { name: "From earlier levels" })).toBeVisible();
    const row = await stop.findByRole("listitem", { name: "4 open from earlier levels" });
    expect(stop.queryByRole("button", { name: "Level 1 · First knack" })).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Show" }));
    for (const name of ["First knack", "Second knack", "Third knack", "Fourth knack"]) {
      expect(stop.getByRole("button", { name: `Level 1 · ${name}` })).toBeVisible();
    }
    expect(stop.queryByRole("listitem", { name: /open from earlier levels/ })).not.toBeInTheDocument();
  });

  test("P6-N1b: a held lineage's open spellcasting ability is named as Origin's among the choices from earlier levels", async () => {
    const user = userEvent.setup();
    const elfIdentity = { id: 760, kind: "species" as const, name: "Elf", source: "IRONVALE", origin: "homebrew" as const };
    const highElf: PcCatalogOptionDetail = {
      id: 761, kind: "lineage", name: "High Elf", source: "IRONVALE", origin: "homebrew", revision: 1, parent: elfIdentity, sections: [{ text: "Of the high towers." }],
      metadata: {}, references: [],
      choices: [{ kind: "ability", key: "spellcasting-ability", label: "Spellcasting ability", count: 1, context: "spellcasting",
        values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }] }],
    };
    const highElfIdentity = { id: highElf.id, kind: highElf.kind, name: highElf.name, source: highElf.source, origin: highElf.origin };
    const elf: PcCatalogOptionDetail = {
      ...elfIdentity, revision: 1, sections: [{ text: "Of the old woods." }], metadata: {}, references: [{ relation: "variant", option: highElfIdentity }],
      choices: [{ kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [highElfIdentity] }],
    };
    const base = ready();
    const lineage: PcFeature = { id: "feature-high-elf" as PcBuild["features"][number]["id"], name: "High Elf", category: "species" as const, choices: [], paragraphs: [],
      source: { name: "High Elf", book: "IRONVALE", catalogId: highElf.id, catalogRevision: 1 }, from: { ref: "species", choice: "lineage" } };
    const answer = { key: "lineage", selections: [{ key: `new-${highElf.id}`, label: "High Elf", catalogId: highElf.id }] };
    const sheet = reprojectSheet(base, { build: {
      ...base.build, species: { name: "Elf", catalogId: elf.id, catalogRevision: 1, choices: [answer] }, features: [...base.build.features, lineage],
    } });
    renderBuild({ sheet }, [...runeguardCatalog(), elf, highElf]);
    const stop = await openStop(user);
    // Origin counts it (the lineage was taken with the origin), so the Level stop names it as Origin's, not as level 1's.
    expect(await stop.findByRole("button", { name: "Origin · Spellcasting ability" })).toBeVisible();
    expect(stop.queryByRole("button", { name: "Level 1 · Spellcasting ability" })).not.toBeInTheDocument();
  });

  test("09-R4: a level-1 choice set aside is not offered again as an open choice from an earlier level", async () => {
    const user = userEvent.setup();
    const skills = {
      key: "skills", label: "Choose skill proficiencies", kind: "skill" as const, count: 2,
      values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
    };
    const catalog = [{ ...runeguard, choices: [skills] }, runeSight, runeWard, runicSurge];
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    const built = reprojectSheet(base, { build: {
      ...base.build, levels,
      customNotes: [{ decision: `level:1:line:${runeguard.id}:skill:choice.skills`, kind: "ruleAside" as const, label: "Choose skill proficiencies set aside" }],
    } });
    renderBuild({ sheet: built }, catalog);
    const stop = await openStop(user);
    await stop.findByText(/^What this level adds/);
    expect(stop.queryByRole("button", { name: /Choose skill proficiencies/ })).not.toBeInTheDocument();
  });

  test("09-R7: a typed choice set aside is not offered again as an open choice from an earlier level", async () => {
    const user = userEvent.setup();
    const tool = { kind: "manual" as const, key: "tool", label: "Artisan's tool", text: "Any artisan's tool" };
    const catalog = [{ ...runeguard, choices: [tool] }, runeSight, runeWard, runicSurge];
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    const withNote = (customNotes: PcBuild["customNotes"]) => own(reprojectSheet(base, { build: { ...base.build, levels, ...(customNotes ? { customNotes } : {}) } }));
    // Control: the typed choice is open at the next Level stop.
    const control = renderBuild({ sheet: withNote(undefined) }, catalog);
    let stop = await openStop(user);
    expect(await stop.findByRole("button", { name: "Level 1 · Artisan's tool" })).toBeVisible();
    control.unmount();

    renderBuild({ sheet: withNote([{ decision: `level:1:choice:${runeguard.id}:tool`, kind: "ruleAside", label: "Artisan's tool set aside" }]) }, catalog);
    stop = await openStop(user);
    await stop.findByText(/^What this level adds/);
    expect(stop.queryByRole("button", { name: /Artisan's tool/ })).not.toBeInTheDocument();
  });

  test("X20: while the sheet's watch joins again the open stop stays, with Confirm waiting", async () => {
    const sheet = ready();
    const waiting = reprojectSheet(sheet, { context: { ...sheet.context, capabilities: { ...sheet.context.capabilities, editBuild: false } } });
    const catalog = createFakeCatalog({ options: runeguardCatalog() });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildView onClose={() => {}} layout="wide" editPending /></PcCatalogAdapterContext.Provider>,
      { sheet: waiting },
    );
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    const confirm = stop.getByRole("button", { name: "Confirm Level 4" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription("Reconnecting to the sheet…");
    expect(screen.queryByText(/Only someone who can edit/)).not.toBeInTheDocument();
  });

  test("X30: while a stop's save is in flight, Details' Save is disabled", async () => {
    const user = userEvent.setup();
    const held = deferred<ReturnType<typeof saveLocally>>();
    renderBuild({ saveBuild: () => held.promise });
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back to sheet" })).toBeDisabled());

    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Soon.");
    expect(details.getByRole("button", { name: "Save" })).toBeDisabled();
    await act(async () => held.resolve({ kind: "conflict", sheet: ready(), reason: "Held for the test." }));
  });
});

test.each([
  ["a shared feature follows its class progression instead of the option level", undefined, 2],
  ["a future placement falls back to the class rule level", 8, 2],
  ["an unreached rule falls back to the current class level", 8, 7],
] as const)("%s and the header counts exactly the drawn stops", async (_, acquiredAtLevel, rule) => {
  const user = userEvent.setup();
  const ward = { ...runeWard, level: 1, choices: [{ key: "rune", kind: "manual" as const, label: "Choose rune", text: "Name" }] };
  const owner = { ...runeguard, references: runeguard.references.map(ref => ref.option.id === ward.id ? { ...ref, level: rule } : ref) };
  const { build } = runeguardTamsin;
  const features = build.features.map(row => row.source.catalogId === ward.id
    ? { ...row, classId: RUNE_IDS.classId, level: undefined, acquiredAtLevel } : row);
  const other = { ...owner, id: 215, name: "Keeper", metadata: {}, references: [{ relation: "progression" as const, level: 1, option: ward }] };
  const otherId = NERIS_IDS.wizard;
  const sheet = own(reprojectSheet(runeguardTamsin, { build: {
    ...build, features,
    classes: [...build.classes, { id: otherId, origin: { catalogId: other.id, name: other.name, choices: [] }, level: 1, hitDie: 8 }],
    levels: [...build.levels!, { level: 4, classId: otherId, hp: { method: "average", value: 5 }, spells: [] }],
  } }));
  renderBuild({ sheet }, [other, owner, runeSight, ward, runicSurge]);
  await user.click(screen.getByRole("button", { name: "Build" }));
  const track = within(await screen.findByRole("navigation", { name: "Build track" }));
  const level = rule > 3 ? 3 : rule;
  expect(track.getByRole("button", { name: `Level ${level}` })).toHaveAccessibleDescription(/1 open/);
  expect(track.getByRole("button", { name: "Level 4" })).toHaveAccessibleDescription(/1 open/);
  const drawn = track.getAllByText(/^\d+ open$/).reduce((sum, node) => sum + parseInt(node.textContent), 0);
  expect(drawn).toBe(2);
  expect(screen.getByText(`${drawn} open`)).toBeVisible();
  expect(screen.getByRole("button", { name: /Choose rune/ })).toBeVisible();
});

test("a feature without a surviving placement or class has its open choice counted and drawn at Origin", async () => {
  const user = userEvent.setup();
  const ward = { ...runeWard, choices: [{ key: "rune", kind: "manual" as const, label: "Choose rune", text: "Name" }] };
  const { build } = runeguardTamsin;
  const features = build.features.map(row => row.source.catalogId === ward.id
    ? { ...row, classId: undefined, level: undefined, acquiredAtLevel: 8 } : row);
  const sheet = own(reprojectSheet(runeguardTamsin, { build: { ...build, features } }));
  renderBuild({ sheet }, [runeguard, runeSight, ward, runicSurge]);
  await user.click(screen.getByRole("button", { name: "Build" }));
  const track = within(await screen.findByRole("navigation", { name: "Build track" }));
  expect(track.getByRole("button", { name: "Origin" })).toHaveAccessibleDescription(/1 open/);
  expect(track.getAllByText(/^\d+ open$/)).toHaveLength(1);
  expect(screen.getAllByText("1 open").some(label => !label.closest("nav"))).toBe(true);
  expect(screen.getByRole("button", { name: /Choose rune/ })).toBeVisible();
});

describe("07: independent feat picks are judged on the pending build", () => {
  const ASI = { feature: 215, feat: 302, other: 303 } as const;
  const identity = ({ id, kind, name, source, origin }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin });
  const asiFeat: PcCatalogOptionDetail = {
    id: ASI.feat, kind: "feat", name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew", revision: 1, families: ["G"],
    sections: [{ text: "Increase one ability score by 2." }], metadata: {}, references: [], choices: [],
  };
  const tough: PcCatalogOptionDetail = { ...asiFeat, id: ASI.other, name: "Tough", sections: [{ text: "Tough." }] };
  const asiFeature: PcCatalogOptionDetail = {
    id: ASI.feature, kind: "classFeature", name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew", level: 4, revision: 1,
    sections: [{ text: "You gain the Ability Score Improvement feat." }], metadata: {}, choices: [],
    references: [{ relation: "mention", option: identity(asiFeat) }],
  };
  const asiClass: PcCatalogOptionDetail = {
    ...runeguard,
    references: [
      { relation: "progression", option: identity(runeSight), level: 1 },
      { relation: "progression", option: identity(runeWard), level: 3 },
      { relation: "progression", option: identity(asiFeature), level: 4 },
    ],
  };

  test("the ASI feat picker assigns the pending level without a choice binding, and the picked feat shows the pending tag", async () => {
    const user = userEvent.setup();
    const options = [asiClass, runeSight, runeWard, asiFeature, asiFeat, tough];
    const view = renderBuild({}, options);
    const requests: Parameters<NonNullable<typeof view.catalog.adapter.useEligible>>[0][] = [];
    view.catalog.adapter.useEligible = request => {
      requests.push(request);
      const rows = options.filter(option => option.kind === "feat" && (!request.ids || request.ids.includes(option.id)));
      return { status: "ready", retry: () => {}, data: {
        rows, offset: 0, limit: 25, total: rows.length, unmetHidden: false, unmetIds: request.ids?.includes(ASI.other) ? [ASI.other] : [],
      } };
    };
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await user.click(await picker.findByRole("option", { name: /^Tough\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Tough" }));
    expect(await stop.findByText(/Prerequisite not met/)).toBeVisible();
    // The picker's own list read (a kind, no IDs) carries the pending level.
    const assigned = requests.filter(request => request.kind === "feat" && !request.ids && request.classes.some(entry => entry.level === 4));
    expect(assigned.length).toBeGreaterThan(0);
    expect(assigned.every(request => request.choice === undefined)).toBe(true);
  });
  test("an unmet feat taken from outside a choice's list keeps its tag in that row after another decision takes focus (07-R1)", async () => {
    const user = userEvent.setup();
    const classTalent = { ...asiClass, choices: [{ kind: "feat" as const, key: "talent", label: "Class talent", count: 1, level: 4, filter: { families: ["T"] } }] };
    const options = [classTalent, runeSight, runeWard, runicSurge, asiFeature, asiFeat, tough];
    const view = renderBuild({}, options);
    view.catalog.adapter.useEligible = request => {
      const rows = options.filter(option => option.kind === "feat" && (!request.ids || request.ids.includes(option.id)));
      return { status: "ready", retry: () => {}, data: {
        rows, offset: 0, limit: 25, total: rows.length, unmetHidden: false, unmetIds: request.ids?.includes(ASI.other) ? [ASI.other] : [],
      } };
    };
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    await user.click(await stop.findByRole("button", { name: "Class talent" }));
    await user.click(stop.getByRole("button", { name: "Pick another feat…" }));
    const picker = within(await stop.findByRole("region", { name: /^Pick another feat/ }));
    await user.click(await picker.findByRole("option", { name: /^Tough\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Tough" }));
    const talentRow = () => within(stop.getByRole("listitem", { name: /^Class talent/ }));
    expect(await talentRow().findByText(/Prerequisite not met/)).toBeVisible();
    // Another decision takes focus: the workspace holding Reset is gone, the row's answer keeps the tag.
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    expect(stop.queryByRole("button", { name: "Reset to standard" })).not.toBeInTheDocument();
    expect(await talentRow().findByText(/Prerequisite not met/)).toBeVisible();
    // Reset still lives in the workspace and clears the tag with the pick.
    await user.click(await stop.findByRole("button", { name: "Class talent" }));
    await user.click(stop.getByRole("button", { name: "Reset to standard" }));
    expect(stop.queryByText(/Prerequisite not met/)).not.toBeInTheDocument();
  });
});

describe("changing a held species' own answers", () => {
  const FROST: PcCatalogOptionDetail = {
    id: 820, kind: "species", name: "Seasonfolk", source: "IRONVALE", origin: "homebrew", edition: "2014", references: [], sections: [],
    metadata: { groups: [
      { id: "season", label: "Season", alternatives: [{ id: "winter", label: "Winter", textOnly: true }, { id: "summer", label: "Summer" }] },
      { id: "season-5", label: "Second season", level: 5, except: "season", alternatives: [{ id: "winter", label: "Winter", textOnly: true }, { id: "summer", label: "Summer", textOnly: true }] },
    ] },
    choices: [
      { key: "trance", kind: "proficiency", label: "Trance", count: 2, values: ["Lute", "Drum", "Horn"].map(label => ({ value: `tool:${label.toLowerCase()}`, label, category: "tool", eligibility: "untrained" })) },
      { key: "warmth", kind: "skill", label: "Warmth", count: 1, values: [{ value: "arcana", label: "Arcana" }], branch: { groupId: "season", alternativeId: "summer" } },
      { key: "dc", kind: "ability", label: "Save DC", count: 1, values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }], context: "spellcasting" },
    ],
  };
  const picked = (key: string, ...values: [string, string][]) => ({ key, selections: values.map(([value, label]) => ({ key: value, label })) });
  const held = () => {
    const base = own(runeguardTamsin);
    return reprojectSheet(base, { build: {
      ...base.build, training: { ...base.build.training, tools: ["Lute", "Drum"] },
      spellSources: [{ id: "source-dc" as PcSpellSourceId, origin: pcCatalogOrigin(FROST), ability: "wis", spells: [] }],
      species: { ...pcCatalogOrigin(FROST), applied: ["claim.tool:lute", "claim.tool:drum"],
        choices: [picked("branch.season", ["winter", "Winter"]), picked("trance", ["tool:lute", "Lute"], ["tool:drum", "Drum"]), picked("dc", ["wis", "Wisdom"])] },
    } });
  };
  const open = async (user: User) => {
    const rendered = renderBuild({ sheet: held() }, [...runeguardCatalog(), FROST]);
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(screen.getByRole("button", { name: "Origin" }));
    return { ...rendered, stop: within(await screen.findByRole("form", { name: "Origin" })) };
  };

  test("each reads done and opens on what is saved; the once-chosen ability stays, and a later level's question is not asked", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = await open(user);
    expect(await stop.findByRole("button", { name: /Season/ })).toHaveAccessibleDescription(/Done Winter/);
    expect(stop.queryByRole("button", { name: /Second season/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: /Save DC/ }));
    expect(stop.queryByRole("button", { name: /^Intelligence/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: /Trance/ }));
    expect(stop.getByRole("button", { name: /^Lute/ })).toHaveAttribute("aria-pressed", "true");
    // Horn for Drum: the kept Lute is held by this same answer, and no reason to refuse it.
    await user.click(stop.getByRole("button", { name: /^Drum/ }));
    // Let go, it can be taken again.
    expect(stop.getByRole("button", { name: /^Drum/ })).toBeEnabled();
    await user.click(stop.getByRole("button", { name: /^Horn/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toMatchObject([{ optionId: FROST.id, selections: [picked("trance", ["tool:lute", "Lute"], ["tool:horn", "Horn"])] }]);
    expect(recorder.saves[0].acquire?.[0].selections).toHaveLength(1);
  });

  test("another season asks its own question in turn, and both are sent", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = await open(user);
    await user.click(await stop.findByRole("button", { name: /Season/ }));
    await user.click(stop.getByRole("button", { name: /^Summer/ }));
    await user.click(await stop.findByRole("button", { name: /Warmth/ }));
    await user.click(stop.getByRole("button", { name: /^Arcana/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.[0].selections).toEqual([picked("branch.season", ["summer", "Summer"]), picked("warmth", ["arcana", "Arcana"])]);
  });
});

describe("changing saved Custom Lineage answers", () => {
  const species = { id: 800, kind: "species", name: "Custom Lineage", source: "TCE", origin: "imported", edition: "2014" } as const;
  const featKey = "custom-lineage-feat";
  const dark: PcCatalogOptionDetail = {
    ...species, id: 801, kind: "lineage", name: "Darkvision", parent: species,
    metadata: { senses: { darkvision: 60 } }, choices: [], references: [], sections: [],
  };
  const trained: PcCatalogOptionDetail = {
    ...dark, id: 802, name: "Skill Proficiency", metadata: {},
    choices: [{ key: "skill-1", kind: "skill", label: "Choose skill proficiencies", count: 1,
      values: [{ value: "history", label: "History" }, { value: "arcana", label: "Arcana" }] }],
  };
  const custom: PcCatalogOptionDetail = {
    ...species, metadata: {}, references: [], sections: [],
    choices: [
      { key: "lineage", kind: "lineage", label: "Choose a lineage", options: [dark, trained], count: 1 },
      { key: featKey, kind: "feat", label: "Choose a feat", count: 1, filter: { families: [] } },
    ],
  };
  const alert: PcCatalogOptionDetail = {
    id: 803, name: "Alert", kind: "feat", source: "XPHB", origin: "imported", edition: "2024",
    metadata: {}, choices: [], references: [], sections: [],
  };
  const lucky = { ...alert, id: 804, name: "Lucky" };
  const tough = { ...alert, id: 805, name: "Tough" };
  const human: PcCatalogOptionDetail = { ...alert, id: 806, name: "Human", kind: "species" };
  const options = [...runeguardCatalog(), custom, dark, trained, alert, lucky, tough, human];
  const answer = (key: string, option: PcCatalogOptionDetail) => ({
    key, selections: [{ key: `new-${option.id}`, label: option.name, catalogId: option.id }],
  });
  const award: PcFeature = {
    id: "feature-alert" as PcFeature["id"], name: alert.name, category: "feat", from: { ref: "species", choice: featKey },
    source: { ...pcCatalogOrigin(alert), applied: ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}'] }, choices: [], paragraphs: [],
  };
  function saved(trait = dark, feat = award) {
    const base = own(runeguardTamsin);
    const feature: PcFeature = {
      id: `feature-${trait.id}` as PcFeature["id"], name: trait.name, category: "species", from: { ref: "species", choice: "lineage" },
      source: { ...pcCatalogOrigin(trait), applied: trait === dark ? ['trait.{"kind":"sense","sense":"darkvision","distance":60}'] : ["claim.skill:arcana"] },
      choices: trait === dark ? [] : [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] }], paragraphs: [],
    };
    return reprojectSheet(base, {
      entity: { ...base.entity, senses: trait === dark ? ["darkvision 60 ft."] : [] },
      build: {
        ...base.build, species: { ...pcCatalogOrigin(custom), catalogId: custom.id, choices: [answer("lineage", trait), answer(featKey, alert)] },
        features: [...base.build.features, feature, feat],
        skills: { history: { rank: "proficient" }, ...(trait === trained ? { arcana: { rank: "proficient" as const } } : {}) },
      },
    });
  }
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const group = (name: string) => screen.getByRole("region", { name });
  const open = async (user: User) => {
    await user.click(button("Build"));
    await user.click(button("Origin"));
    await screen.findByRole("form", { name: "Origin" });
  };

  test("switching traits in either direction previews the skill and sight and sends only the new award and its answers", async () => {
    const user = userEvent.setup();
    const sheet = saved();
    const { recorder } = renderBuild({ sheet, saveBuild: (change, current) => {
      const next = saved(change.acquire?.[0].selections?.[0].selections[0].catalogId === trained.id ? trained : dark);
      return { kind: "ok", sheet: reprojectSheet(next, {
        entity: { ...next.entity, templateId: current.entity.templateId }, revisions: { ...current.revisions, build: current.revisions.build + 1 },
      }) };
    } }, options);
    await open(user);
    expect(button("Origin")).not.toHaveAccessibleDescription(/\d+ open/);
    await user.click(button("Languages"));
    await user.click(button("Giant"));
    await user.click(button("Change trait…"));
    await user.click(button("Skill Proficiency"));
    expect(button("Confirm change")).toBeDisabled();
    await user.click(await screen.findByRole("button", { name: /Skill Proficiency · Skill proficiency/ }));
    expect(button(/^History/)).toBeDisabled();
    await user.click(button(/^Arcana/));
    expect(group("Removes")).toHaveTextContent(/darkvision 60 ft/i);
    expect(group("Adds")).toHaveTextContent(/Skill Proficiency.*Arcana/);
    expect(group("Keeps")).toHaveTextContent("Alert");
    expect(recorder.saves).toEqual([]);
    await user.click(button("Confirm change"));
    expect(recorder.saves).toHaveLength(1);
    const [first] = recorder.saves;
    expect(first.build.features).toContainEqual(award);
    expect(first.build.training.languages).not.toContain("Giant");
    expect(first.acquire).toEqual([
      { optionId: custom.id, selections: [answer("lineage", trained)], keys: ["800:feature:choice.lineage.802"] },
      { optionId: trained.id, selections: [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] }], keys: ["802:skill:choice.skill-1.arcana"] },
    ]);
    expect(await screen.findByRole("button", { name: "Languages" })).toHaveAccessibleDescription(/Giant/);
    await user.click(button("Change trait…"));
    await user.click(button("Darkvision"));
    expect(group("Removes")).toHaveTextContent("Arcana");
    expect(group("Removes")).not.toHaveTextContent("History");
    expect(group("Adds")).toHaveTextContent("Darkvision 60 ft.");
    expect(group("Keeps")).toHaveTextContent("Alert");
    await user.click(button("Confirm change"));
    expect(recorder.saves[1].build.features).toContainEqual(award);
    expect(recorder.saves[1].expectedRevision).toBe(sheet.revisions.build + 1);
    expect(recorder.saves[1].acquire).toEqual([
      { optionId: custom.id, selections: [answer("lineage", dark)], keys: ["800:feature:choice.lineage.801"] },
      { optionId: dark.id, keys: ["801:sense:darkvision.60"] },
    ]);
  });

  test("both pickers cancel without writing, and leaving for Human releases the two awards but keeps independent History", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild({ sheet: saved() }, options);
    await open(user);
    await user.click(button("Change trait…"));
    await user.click(button("Skill Proficiency"));
    await user.click(button("Cancel change"));
    expect(button("Custom Lineage · Lineage")).toHaveAccessibleDescription("Done Darkvision");
    await user.click(button("Change feat…"));
    await user.click(screen.getByRole("checkbox", { name: "Tough" }));
    expect(group("Removes")).toHaveTextContent("Alert");
    expect(group("Keeps")).toHaveTextContent("Darkvision");
    await user.click(button("Cancel change"));
    expect(button("Choose a feat")).toHaveAccessibleDescription("Done Alert");
    expect(screen.queryByRole("button", { name: /Remove species/ })).toBeNull();
    await user.click(button("Change species…"));
    expect(screen.queryByRole("button", { name: "Confirm change" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /^Human\b/ }));
    await user.click(await screen.findByRole("button", { name: "Select Human" }));
    expect(await screen.findByRole("region", { name: "Removes" })).toHaveTextContent("Alert");
    expect(group("Removes")).toHaveTextContent("Darkvision");
    expect(recorder.saves).toEqual([]);
    await user.click(button("Confirm change"));
    const [save] = recorder.saves;
    expect(save.build.species?.catalogId).toBe(human.id);
    expect(save.build.features.some(feature => feature.from?.ref === "species")).toBe(false);
    expect(save.build.skills.history?.rank).toBe("proficient");
  });

  function hiddenTough(kind: "single" | "edited" | "repeated"): PcSheet {
    const feat: PcFeature = {
      ...award, id: "feature-tough" as PcFeature["id"], name: tough.name,
      source: { name: tough.name, book: tough.source, applied: ["effect.hp=level:2", ...(kind === "repeated" ? ["effect.vitalGroup=0"] : [])] },
      ...(kind === "edited" && { paragraphs: ["My version"], sourceParagraphs: ["Original"] }),
    };
    const held = saved(dark, feat);
    const hidden = { key: featKey, selections: [{ key: "saved", label: tough.name }] };
    const features = [...held.build.features];
    const catalogStates: PcSheet["catalogStates"] = { [`feature:${feat.id}`]: "current" as const };
    if (kind === "repeated") {
      const id = "feature-independent" as PcFeature["id"];
      features.push({ ...feat, id, from: undefined });
      catalogStates[`feature:${id}`] = "current";
    }
    const sheet = reprojectSheet(held, {
      entity: { ...held.entity, hp: 30 },
      build: { ...held.build, species: { ...held.build.species!, choices: [answer("lineage", dark), hidden] }, features, hpCredit: 6 },
    });
    return { ...sheet, catalogStates };
  }

  test("replacing hidden Tough at level 3 shows its known loss, says the save settles the rest, and leaves the redacted build as it is", async () => {
    const user = userEvent.setup();
    const sheet = hiddenTough("single");
    const { recorder, catalog } = renderBuild({ sheet }, options.filter(option => option !== tough));
    await open(user);
    await user.click(button("Change feat…"));
    await user.click(screen.getByRole("checkbox", { name: "Lucky" }));
    expect(screen.getByText("Max HP 30 → 24 (Tough -6)")).toBeVisible();
    // The hidden entry may have raised Constitution too, which this player is not told: nothing is confirmed.
    expect(screen.getByText("Maximum HP may change when this is saved.")).toBeVisible();
    expect(recorder.saves).toEqual([]);
    await user.click(button("Confirm change"));
    expect(recorder.saves).toEqual([{
      expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ optionId: custom.id, selections: [answer(featKey, lucky)], keys: [`800:feature:choice.${featKey}.${lucky.id}`] }],
    }]);
    expect(catalog.calls.details).not.toContain(tough.id);
  });

  test.each(["edited", "repeated"] as const)("replacing hidden Tough keeps its HP when %s", async kind => {
    const user = userEvent.setup();
    const sheet = hiddenTough(kind);
    const { recorder } = renderBuild({ sheet }, options.filter(option => option !== tough));
    await open(user);
    await user.click(button("Change feat…"));
    await user.click(screen.getByRole("checkbox", { name: "Lucky" }));
    if (kind === "edited") expect(group("Keeps")).toHaveTextContent("Tough");
    expect(screen.queryByText(/^Max HP /)).toBeNull();
    await user.click(button("Confirm change"));
    // An edited copy stays, so its maximum is known. A second hidden copy goes, with whatever else its entry gave.
    expect(recorder.saves[0].confirmedMaximum).toEqual(kind === "edited" ? { maximum: 30, credit: 6 } : undefined);
    expect(recorder.saves[0].build).toEqual(sheet.build);
  });

  test.each(["hidden", "edited", "typed"])("replacing Skill Proficiency (%s) only flags uncertain training for a displaced link", async kind => {
    const user = userEvent.setup();
    const held = saved(trained);
    const hidden = { key: "lineage", selections: [{ key: "saved", label: trained.name }] };
    const sheet = reprojectSheet(held, { build: {
      ...held.build, species: { ...held.build.species!, choices: [hidden, answer(featKey, alert)] },
      features: held.build.features.map(feature => feature.from?.choice !== "lineage" ? feature : {
        ...feature, source: { name: trained.name }, ...(kind === "edited" && { paragraphs: ["My version"], sourceParagraphs: ["Original"] }),
      }),
    } });
    if (kind !== "typed") sheet.catalogStates = { [`feature:feature-${trained.id}`]: "current" as const };
    const visible = { ...custom, choices: custom.choices.map(choice => choice.kind === "lineage" ? { ...choice, options: [dark] } : choice) };
    renderBuild({ sheet }, options.filter(option => option !== trained).map(option => option === custom ? visible : option));
    await open(user);
    await user.click(button("Change trait…"));
    await user.click(button("Darkvision"));
    if (kind === "hidden") {
      expect(group("Checked on save")).toHaveTextContent("Arcana");
      expect(group("Checked on save")).not.toHaveTextContent("History");
    } else {
      expect(group("Keeps")).toHaveTextContent("Skill Proficiency");
      expect(screen.queryByRole("region", { name: "Checked on save" })).toBeNull();
    }
    expect(group("Removes")).not.toHaveTextContent("Arcana");
    expect(group("Keeps")).toHaveTextContent("Alert");
  });

  test("a hidden Skill Expert award lists its prefixed Expertise answer for checking on save", async () => {
    const user = userEvent.setup();
    const name = "Skill Expert";
    const held = saved(dark, {
      ...award, name, source: { name }, choices: [{ key: "expertise-1", rank: "expertise", selections: [{ key: "skill:stealth", label: "Stealth" }] }],
    });
    const hidden = { key: featKey, selections: [{ key: "saved", label: name }] };
    const sheet = reprojectSheet(held, { build: {
      ...held.build, species: { ...held.build.species!, choices: [answer("lineage", dark), hidden] },
      skills: { ...held.build.skills, stealth: { rank: "expertise" } },
    } });
    sheet.catalogStates = { [`feature:${award.id}`]: "current" as const };
    renderBuild({ sheet }, options);
    await open(user);
    await user.click(button("Change feat…"));
    await user.click(screen.getByRole("checkbox", { name: "Lucky" }));
    expect(group("Checked on save")).toHaveTextContent("Stealth");
    expect(group("Removes")).not.toHaveTextContent("Stealth");
  });

  test("a conflict refreshes the trait picker and never reconstructs a redacted feat link", async () => {
    const user = userEvent.setup();
    const held = saved(trained, { ...award, source: { name: award.name } });
    const hidden = { key: featKey, selections: [{ key: "saved", label: award.name }] };
    const sheet = reprojectSheet(held, { build: {
      ...held.build, species: { ...pcCatalogOrigin(custom), catalogId: custom.id, choices: [answer("lineage", trained), hidden] },
    } });
    const { recorder, catalog } = renderBuild({ sheet, saveBuild: (change, current) => {
      if (change.expectedRevision !== sheet.revisions.build) return saveLocally(current, change);
      return { kind: "conflict", reason: "Updated elsewhere", sheet: reprojectSheet(current, {
        revisions: { ...current.revisions, build: current.revisions.build + 1 },
      }) };
    } }, options.filter(option => option.id !== alert.id));
    await open(user);
    await user.click(button("Change trait…"));
    await user.click(button("Darkvision"));
    await user.click(button("Confirm change"));
    expect(await screen.findByText(/Updated elsewhere/)).toBeVisible();
    expect(button("Confirm change")).toBeDisabled();
    expect(button("Custom Lineage · Lineage")).toHaveAccessibleDescription(/Skill Proficiency/);
    await user.click(button("Darkvision"));
    await user.click(button("Confirm change"));
    expect(recorder.saves[1].expectedRevision).toBe(sheet.revisions.build + 1);
    expect(recorder.saves[1].build.species?.choices).toContainEqual(hidden);
    expect(catalog.calls.details).not.toContain(alert.id);
  });

  test("the same choice keys on a different species do not enable these controls", async () => {
    const user = userEvent.setup();
    const other = { ...custom, name: "River Folk", source: "HB", origin: "homebrew" as const };
    const sheet = saved();
    renderBuild({ sheet: reprojectSheet(sheet, { build: {
      ...sheet.build, species: { ...sheet.build.species!, name: other.name, book: other.source },
    } }) }, options.map(option => option === custom ? other : option));
    await open(user);
    expect(button("River Folk · Lineage")).toHaveAccessibleDescription(/Darkvision/);
    expect(button("Choose a feat")).toHaveAccessibleDescription(/Alert/);
    expect(screen.queryByRole("button", { name: /^Change (feat|trait)/ })).toBeNull();
    expect(button("Change species…")).toBeEnabled();
  });

  test("an edited award stays, and an option lost while drafting cannot replace it", async () => {
    const user = userEvent.setup();
    const sheet = saved(dark, { ...award, paragraphs: ["My version"], sourceParagraphs: ["Original"] });
    const { recorder, catalog } = renderBuild({ sheet }, options);
    await open(user);
    await user.click(button("Change feat…"));
    await user.click(screen.getByRole("checkbox", { name: "Lucky" }));
    expect(group("Keeps")).toHaveTextContent("Alert");
    expect(group("Removes")).not.toHaveTextContent("Alert");
    act(() => catalog.update(rows => rows.filter(row => row.id !== lucky.id)));
    expect(button("Confirm change")).toBeDisabled();
    await user.click(button("Refresh choices"));
    expect(screen.queryByRole("checkbox", { name: "Lucky" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Tough" }));
    expect(button("Confirm change")).toBeEnabled();
    expect(recorder.saves).toEqual([]);
  });

  test("a refused feat refreshes eligibility and leaves the old answer until a visible replacement is confirmed", async () => {
    const user = userEvent.setup();
    const sheet = saved();
    const catalog = createFakeCatalog({ options });
    let refreshed = false;
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={{
        ...catalog.adapter,
        useDetails: ids => ({ ...catalog.adapter.useDetails(ids), refresh: () => { refreshed = true; } }),
        useEligible: request => {
          const rows = (refreshed ? [tough] : [lucky]).filter(row => !request.ids || request.ids.includes(row.id));
          const unmetIds = request.choice?.owner === "species" && request.choice.key === featKey && request.includeUnmet ? [tough.id] : [];
          return { status: "ready", retry: () => {}, data: { rows, offset: 0, limit: 25, total: rows.length, unmetHidden: false, unmetIds } };
        },
      }}><BuildHost /></PcCatalogAdapterContext.Provider>,
      { sheet, saveBuild: (change, current) => refreshed ? saveLocally(current, change)
        : { kind: "invalid", issues: [{ path: "acquire.0.selections.0.selections.0.catalogId", message: "No longer visible" }] } },
    );
    await open(user);
    await user.click(button("Change feat…"));
    await user.type(screen.getByRole("searchbox", { name: "Filter options by name" }), "Lucky");
    await user.click(screen.getByRole("checkbox", { name: "Lucky" }));
    await user.click(button("Confirm change"));
    expect(await screen.findByText(/No longer visible/)).toBeVisible();
    expect(button("Choose a feat")).toHaveAccessibleDescription(/Alert/);
    expect(screen.getByRole("searchbox", { name: "Filter options by name" })).toHaveValue("");
    expect(button("Confirm change")).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Lucky" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Tough" }));
    expect(button("Choose a feat")).toHaveAccessibleDescription(/Prerequisite not met/);
    expect(group("Adds")).toHaveTextContent("Tough");
    await user.click(button("Confirm change"));
    expect(recorder.saves).toHaveLength(2);
    for (const [index, option] of [lucky, tough].entries()) {
      const save = recorder.saves[index];
      expect(save.build.features).toContainEqual(award);
      expect(save.expectedRevision).toBe(sheet.revisions.build);
      expect(save.acquire).toEqual([{ optionId: custom.id, selections: [answer(featKey, option)], keys: [`800:feature:choice.${featKey}.${option.id}`] }]);
    }
  });
});

test("a subclass chosen on the finished stop names the class feature it takes the place of", async () => {
  const user = userEvent.setup();
  const skin: PcCatalogOptionDetail = { ...runeWard, id: 9701, kind: "subclassFeature", name: "Stone Skin", level: 3 };
  const replacing: PcCatalogOptionDetail = {
    ...stonebound, metadata: { replacesClassFeatures: [{ name: runeWard.name, source: runeWard.source, level: 3 }] },
    references: [{ relation: "progression", option: skin, level: 3 }],
  };
  // The class gave Rune Ward, as its award mark says.
  const features = runeguardTamsin.build.features.map(entry => entry.id === RUNE_IDS.wardFeature
    ? { ...entry, classId: RUNE_IDS.classId, source: { ...entry.source, applied: [`award.class:${RUNE_IDS.classId}`] } } : entry);
  const sheet = own(reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build, features } }));
  renderBuild({ sheet }, [...withSubclass(3).filter(option => option.id !== stonebound.id), replacing, skin]);
  await user.click(screen.getByRole("button", { name: "Build" }));
  const track = within(await screen.findByRole("navigation", { name: "Build track" }));
  await user.click(track.getByRole("button", { name: "Level 3" }));
  const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
  await user.click(await stop.findByRole("button", { name: "Choose…" }));
  const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
  await user.click(await picker.findByRole("option", { name: /^Stonebound\b/ }));
  await user.click(await picker.findByRole("button", { name: "Select Stonebound" }));
  expect(await stop.findByText("Saving removes: Rune Ward.")).toBeVisible();
});
