import { createRef, useState, type RefObject } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, gmContext, NERIS_IDS, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { deferred, renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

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
  ({ level, classId: RUNE_IDS.classId, ...(hp ? { hp } : {}) });

describe("the Level stop takes a level as the dialog did", () => {
  test("level 3 → 4 sends only the new level's keys, the level, the hit points and the level's record", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);

    const plan = within(stop.getByRole("region", { name: "What Runeguard adds" }));
    // Only what level 4 adds: Runic Surge, taken without a tick box. What Tamsin holds is not drawn.
    expect(plan.getByText("Runic Surge")).toBeVisible();
    expect(plan.queryByRole("checkbox")).not.toBeInTheDocument();
    for (const held of [/Rune Ward/, /Rune Charges/, /Hit Die d12/, /Already has/, /earlier level/]) {
      expect(plan.queryByText(held)).not.toBeInTheDocument();
    }
    // The row names what the level adds, not every option the character holds.
    expect(stop.getByRole("button", { name: "This adds" })).toHaveAccessibleDescription("Done Runic Surge");
    await focusOn(user, stop, "Hit points");
    expect(stop.getByText(/Maximum HP 7 → 15/)).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    // The granted level is taken: nothing more is available, so the stop goes.
    await waitFor(() => expect(screen.queryByRole("form", { name: /^Level / })).not.toBeInTheDocument());

    expect(recorder.saves).toHaveLength(1);
    const [save] = recorder.saves;
    expect(save.expectedRevision).toBe(5);
    expect(save.build.classes).toMatchObject([{ id: RUNE_IDS.classId, level: 4, hitDie: 12 }]);
    expect(save.build.levels).toEqual([record(4, { method: "average", value: 7 })]);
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
    expect(recorder.saves[0].build.levels).toEqual([record(4, { method: "average", value: 7 })]);
    expect(recorder.saves[0].acquire).toBeUndefined();
  });

  test("a level that adds nothing says so", async () => {
    const user = userEvent.setup();
    renderBuild({}, [{ ...runeguard, references: runeguard.references.filter(entry => entry.level !== 4) }, runeSight, runeWard, runicSurge]);
    const stop = await openStop(user);
    expect(within(stop.getByRole("region", { name: "This adds" })).getByText("Nothing new.")).toBeVisible();
  });

  test("unticking a new line leaves its key out", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toBeUndefined();
    expect(recorder.saves[0].build.classes[0].level).toBe(4);
    expect(recorder.saves[0].build.levels).toEqual([record(4, { method: "average", value: 7 })]);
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
    await focusOn(user, stop, "This adds");
    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));

    expect(await stop.findByText(/changed elsewhere/i)).toBeVisible();
    expect(subclassRow(stop).getByText("Stonebound")).toBeVisible();
    expect(stop.getByRole("checkbox", { name: /Runic Surge/ })).not.toBeChecked();
    await focusOn(user, stop, "Hit points");
    expect(stop.getByRole("spinbutton", { name: "Hit points rolled on a d12" })).toHaveValue(11);

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1]).toMatchObject({ expectedRevision: 6, entity: { hp: 19 } });
    expect(recorder.saves[1].build.classes[0].subclass).toMatchObject({ name: "Stonebound", catalogId: RUNE_IDS.stonebound });
    expect(recorder.saves[1].build.levels).toEqual([record(4, { method: "manual", value: 11 })]);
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
    expect(build.levels).toEqual([{ level: 4, classId: build.classes[1].id, hp: { method: "average", value: 11 } }]);
    // d20 average 11 + CON 1.
    expect(entity).toEqual({ hp: 19 });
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
    expect(track).toHaveTextContent("Levels 1–3");
    expect(track).toHaveTextContent("Built before level tracking");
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
    await user.click(stop.getByRole("radio", { name: /Wizard 4 → 5/ }));
    await focusOn(user, stop, "Hit points");
    expect(within(stop.getByRole("region", { name: "Hit points" })).getByText(/The encounter controls hit points/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 7" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toBeUndefined();
    expect(recorder.saves[0].build.levels).toEqual([{ level: 7, classId: NERIS_IDS.wizard }]);
  });
});

describe("the subclass decision", () => {
  test("the class's own subclass level decides, not the lowest subclass row", async () => {
    const user = userEvent.setup();
    renderBuild({}, withSubclass(5));
    const stop = await openStop(user);
    await stop.findByRole("region", { name: "What Runeguard adds" });
    expect(stop.queryByRole("listitem", { name: /^Subclass/ })).not.toBeInTheDocument();
  });

  test("without the class's datum the lowest subclass row decides; Skip for now leaves it out of the save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild({}, withSubclass());
    const stop = await openStop(user);
    const subclass = within(await stop.findByRole("listitem", { name: /^Subclass/ }));
    await user.click(subclass.getByRole("button", { name: "Skip for now" }));
    expect(subclass.getByText("Skipped for now")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.classes[0].subclass).toBeUndefined();
  });

  test("undoing another class gives back the subclass answers as they were: a choice, then a skip", async () => {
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
    await user.click(subclassRow(stop).getByRole("button", { name: "Skip for now" }));
    await takeGloomblade();
    expect(subclassRow(stop).getByText("Skipped for now")).toBeVisible();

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

  test("a Details save on a build with level records, origin scores and off-path notes sends them unchanged", async () => {
    const user = userEvent.setup();
    const levels = [record(2, { method: "average", value: 7 }), record(3)];
    const originScores = { method: "pointBuy" as const, base: { str: 8, dex: 12, con: 13, int: 15, wis: 10, cha: 10 } };
    const offPath = [{ decision: "level:3:hp", kind: "typedValue" as const, label: "Typed hit points" }];
    const sheet = own(reprojectSheet(runeguardTamsin, { build: { ...runeguardTamsin.build, levels, originScores, offPath } }));
    const { recorder } = renderBuild({ sheet });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByText("Edit by hand");
    const details = await showDetails(user, "Basics");
    await user.type(details.getByRole("textbox", { name: "Progression notes" }), "Training soon.");
    await user.click(details.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build).toMatchObject({ levels, originScores, offPath });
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

  test("without a level to take, Build opens on Origin", async () => {
    const user = userEvent.setup();
    renderBuild({ sheet: own(runeguardTamsin) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(await screen.findByRole("form", { name: "Origin" })).toBeVisible();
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

describe("cleanup from earlier steps", () => {
  test("X16: a choice of the new level answered and then skipped for now leaves the save without its selections", async () => {
    const user = userEvent.setup();
    const lore = { key: "rune-lore", label: "Rune lore", kind: "skill" as const, count: 1, level: 4, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] };
    const { recorder } = renderBuild({}, [{ ...runeguard, choices: [lore] }, runeSight, runeWard, runicSurge]);
    const stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    const choices = within(stop.getByRole("region", { name: "Choices at this level" }));
    expect(choices.getByText("Skipped for now")).toBeVisible();
    await user.click(stop.getByRole("radio", { name: "Arcana" }));
    expect(choices.getByText("Answered")).toBeVisible();
    await user.click(choices.getByRole("button", { name: "Skip Rune lore for now" }));
    expect(choices.getByText("Skipped for now")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [request] = recorder.saves[0].acquire ?? [];
    expect(request).not.toHaveProperty("selections");
    expect(request.keys.some(key => key.includes("choice.rune-lore"))).toBe(false);
  });

  test("X35: at a later Level stop the class's level-1 choice is offered only while the build does not hold its answer", async () => {
    const user = userEvent.setup();
    const skills = {
      key: "skills", label: "Choose skill proficiencies", kind: "skill" as const, count: 2,
      values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
    };
    const catalog = [{ ...runeguard, choices: [skills] }, runeSight, runeWard, runicSurge];
    // Built through the stops: levels 1–3 recorded, and the level-1 skills taken.
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const answered = ready();
    const built = reprojectSheet(answered, { build: {
      ...answered.build, levels, skills: { ...answered.build.skills, athletics: { rank: "proficient" }, religion: { rank: "proficient" } },
    } });
    const { unmount } = renderBuild({ sheet: built }, catalog);
    let stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    expect(stop.queryByText(/Open choices from earlier levels/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();
    unmount();

    // Skipped at level 1: it is still open, so the Level stop offers it again.
    renderBuild({ sheet: own(reprojectSheet(built, { build: { ...built.build, skills: answered.build.skills } })) }, catalog);
    stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    expect(stop.getByText("Open choices from earlier levels (1)")).toBeVisible();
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
      offPath: [{ decision: `level:1:line:${runeguard.id}:skill:choice.skills`, kind: "ruleAside" as const, label: "Choose skill proficiencies set aside" }],
    } });
    renderBuild({ sheet: built }, catalog);
    const stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    expect(stop.queryByText(/Open choices from earlier levels/)).not.toBeInTheDocument();
  });

  test("09-R7: a typed choice set aside is not offered again as an open choice from an earlier level", async () => {
    const user = userEvent.setup();
    const tool = { kind: "manual" as const, key: "tool", label: "Artisan's tool", text: "Any artisan's tool" };
    const catalog = [{ ...runeguard, choices: [tool] }, runeSight, runeWard, runicSurge];
    const levels = [record(1, { method: "max", value: 12 }), record(2, { method: "average", value: 7 }), record(3, { method: "average", value: 7 })];
    const base = ready();
    const withNote = (offPath: PcBuild["offPath"]) => own(reprojectSheet(base, { build: { ...base.build, levels, ...(offPath ? { offPath } : {}) } }));
    // Control: the typed choice is open at the next Level stop.
    const control = renderBuild({ sheet: withNote(undefined) }, catalog);
    let stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    expect(stop.getByText("Open choices from earlier levels (1)")).toBeVisible();
    control.unmount();

    renderBuild({ sheet: withNote([{ decision: `level:1:choice:${runeguard.id}:tool`, kind: "ruleAside", label: "Artisan's tool set aside" }]) }, catalog);
    stop = await openStop(user);
    await focusOn(user, stop, "This adds");
    expect(stop.queryByText(/Open choices from earlier levels/)).not.toBeInTheDocument();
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
