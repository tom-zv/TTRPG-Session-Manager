import { act, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcClassId, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { favored, rangerFixture, tireless } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { previewRest } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { pcCastChoices } from "./CastPopover.js";
import { PlayTab } from "./PlayTab.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const button = (name: string) => screen.getByRole("button", { name });

test.each(["full", "quick"] as const)("%s Play sends the chosen payment and keeps the alternative independent", async variant => {
  const user = userEvent.setup();
  const base = rangerFixture(1);
  const classId = "wizard" as PcClassId;
  base.build.classes.push({ id: classId, origin: { name: "Wizard", applied: ["effect.wizard=wizard"] }, level: 1, hitDie: 6, spellcasting: "full" });
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: variant === "quick" ? boundNeris.context : base.context,
    play: { ...base.play, spent: { [favored]: 1 }, wizards: [{ classId, concentrating: true }] } });
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={variant} />, { sheet });
  await user.click(button("Cast Hunter's Mark"));
  const popup = within(screen.getByRole("dialog", { name: "Cast Hunter's Mark" }));
  const free = popup.getByRole("button", { name: /Favored Enemy/ });
  const slot = popup.getByRole("button", { name: /Level 1 slot/ });
  expect(free).toHaveTextContent("1 of 2 left");
  expect(slot).toHaveTextContent(variant === "full" ? "Ends your previous Concentration" : "Level 1 slot");
  await user.click(variant === "quick" ? free : slot);
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "cast",
    payment: variant === "quick" ? { kind: "freeUse", poolId: favored } : { kind: "slot", poolId: "slot:1" } })]);
});

test("a sheet away from the board points to the encounter instead of paying for a mark", async () => {
  const user = userEvent.setup();
  const base = rangerFixture(1);
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: boundNeris.context });
  const { sourceId, id: spellId } = sheet.calculated.spells[0];
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet: { ...sheet, huntersMarks: [{ sourceId, spellId, printing: "revised" }] } });
  await user.click(button("Cast Hunter's Mark"));
  const popup = within(screen.getByRole("dialog", { name: "Cast Hunter's Mark" }));
  expect(popup.getByText("Open this character’s sheet on the encounter board to cast Hunter's Mark.")).toBeVisible();
  expect(popup.queryByRole("button", { name: /Favored Enemy|slot/ })).toBeNull();
  expect(recorder.runs).toEqual([]);
});

/** A level 17 Winter Walker, as the server reads one. */
function winterRanger(tempHp = 0, spent: Record<string, number> = {}) {
  const base = rangerFixture(17);
  const haunt = "haunt" as PcManualPoolId;
  const [{ id: classId }] = base.build.classes;
  base.build.pools.push({ id: haunt, label: "Frozen Haunt", source: { name: "Frozen Haunt" }, resourceKey: "frozen-haunt", capacity: 0,
    scaling: { kind: "fixed", amount: 1, classId }, recovery: [{ on: "long", kind: "all" }] });
  const sheet = reprojectSheet(base, { ranger: base.ranger, play: { ...base.play, tempHp, spent } });
  const { sourceId, id: spellId } = sheet.calculated.spells[0];
  return { ...sheet, winterWalker: { level: 17, marks: [{ sourceId, spellId }], haunt } };
}
const winterDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button("Cast Hunter's Mark"));
  return within(screen.getByRole("dialog", { name: "Cast Hunter's Mark" }));
};

test("a Winter Walker's cast waits for the d10 and for each choice about temporary HP, and Escape sends nothing", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet: winterRanger(8) });
  let popup = await winterDialog(user);
  const roll = popup.getByRole("spinbutton", { name: "d10 result" });
  expect(roll).toHaveFocus();
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  await user.type(roll, "11");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  await user.clear(roll);
  await user.type(roll, "4");
  expect(popup.getByText("21 temporary HP")).toBeVisible();
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ })); // Nothing says what happens to the 8 yet.
  await user.selectOptions(popup.getByRole("combobox", { name: /Temporary HP/ }), "Replace with new 21");
  await user.keyboard("{Escape}");
  expect(recorder.runs).toEqual([]);
  popup = await winterDialog(user);
  expect(popup.getByRole("spinbutton", { name: "d10 result" })).toHaveValue(null);
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "4");
  await user.selectOptions(popup.getByRole("combobox", { name: /Temporary HP/ }), "Replace with new 21");
  // Another roll is another amount to agree to.
  await user.clear(popup.getByRole("spinbutton", { name: "d10 result" }));
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "2");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([]);
  await user.selectOptions(popup.getByRole("combobox", { name: /Temporary HP/ }), "Keep existing 8");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "cast", winter: { roll: 2, tempHp: { choice: "keep", over: 8 } } })]);
});

/** Reads the sheet again, as a host does when someone else changed it. */
const watched = (before: ReturnType<typeof winterRanger>, change: (sheet: ReturnType<typeof winterRanger>) => object) =>
  renderSheet(adapter => <><PlayTab layout="compact" /><button type="button" onClick={() => void adapter.refresh()}>Watch</button></>,
    { sheet: before, refresh: sheet => ({ ...sheet, ...change(sheet as ReturnType<typeof winterRanger>) }) });
const press = (name: string) => act(async () => { screen.getByText(name).click(); await Promise.resolve(); });

test("a level that someone else changes asks about the new amount before it replaces temporary HP", async () => {
  const user = userEvent.setup();
  const { recorder } = watched(winterRanger(19), ({ winterWalker: { marks } }) => ({ winterWalker: { level: 14, marks } }));
  const popup = await winterDialog(user);
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "5");
  await user.selectOptions(popup.getByRole("combobox", { name: /Temporary HP/ }), "Replace with new 22");
  await press("Watch");
  expect(popup.getByText("19 temporary HP")).toBeVisible();
  expect(popup.getByRole("combobox", { name: /Temporary HP/ })).toHaveValue("");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([]);
  await user.selectOptions(popup.getByRole("combobox", { name: /Temporary HP/ }), "Keep existing 19");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toHaveLength(1);
});

test("a form that a watched change took away can still be declined, and the cast goes on without it", async () => {
  const user = userEvent.setup();
  const { recorder } = watched(winterRanger(), ({ winterWalker: { marks } }) => ({ winterWalker: { level: 14, marks } }));
  const popup = await winterDialog(user);
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "5");
  await user.selectOptions(popup.getByRole("combobox", { name: /Frozen Haunt/ }), "Adopt the form · free use");
  await press("Watch");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([]);
  expect(popup.getByRole("alert")).toHaveTextContent("no longer available");
  await user.selectOptions(popup.getByRole("combobox", { name: /Frozen Haunt/ }), "Stay as you are");
  expect(popup.queryByRole("combobox", { name: /Frozen Haunt/ })).toBeNull();
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([expect.objectContaining({ winter: { roll: 5 } })]);
});

test("Frozen Haunt is chosen in the cast: free first, then with a level 4+ slot that the cast cannot take as well", async () => {
  const user = userEvent.setup();
  const first = renderSheet(<PlayTab layout="compact" />, { sheet: winterRanger() });
  let popup = await winterDialog(user);
  const options = () => within(popup.getByRole("combobox", { name: /Frozen Haunt/ })).getAllByRole("option").map(option => option.textContent);
  expect(options()).toEqual(["Stay as you are", "Adopt the form · free use"]);
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "4");
  await user.selectOptions(popup.getByRole("combobox", { name: /Frozen Haunt/ }), "Adopt the form · free use");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(first.recorder.runs).toEqual([expect.objectContaining({ winter: { roll: 4, haunt: "haunt" } })]);
  first.unmount();

  const later = renderSheet(<PlayTab layout="compact" />, { sheet: winterRanger(0, { haunt: 1 }) });
  popup = await winterDialog(user);
  expect(options()).toEqual(["Stay as you are", "Adopt the form · Level 4 slot · 3 left", "Adopt the form · Level 5 slot · 1 left"]
    .map(text => expect.stringMatching(new RegExp(text.replace(/Level (\d) slot/, "Level $1.*slots?"))) as string));
  await user.type(popup.getByRole("spinbutton", { name: "d10 result" }), "4");
  await user.selectOptions(popup.getByRole("combobox", { name: /Frozen Haunt/ }), "slot:5");
  expect(popup.queryByRole("button", { name: /^Level 5/ })).toBeNull();
  await user.click(popup.getByRole("button", { name: /^Level 4/ }));
  expect(later.recorder.runs).toEqual([expect.objectContaining({ payment: { kind: "slot", poolId: "slot:4" }, winter: { roll: 4, haunt: "slot:5" } })]);
});

test("a concealed character's sheet pays only for a quarry off the board, and says no more than that", async () => {
  const user = userEvent.setup();
  const base = rangerFixture(1);
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: { ...base.context, authority: { kind: "other-scope" } } });
  const { sourceId, id: spellId } = sheet.calculated.spells[0];
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet: { ...sheet, huntersMarks: [{ sourceId, spellId, printing: "revised" }] } });
  await user.click(button("Cast Hunter's Mark"));
  const popup = within(screen.getByRole("dialog", { name: "Cast Hunter's Mark" }));
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ })); // Nothing is said about the quarry yet.
  expect(recorder.runs).toEqual([]);
  const quarry = popup.getByRole("combobox", { name: /Quarry/ });
  expect(within(quarry).getAllByRole("option").map(option => option.textContent)).toEqual(["Choose", "Not on the board"]);
  await user.selectOptions(quarry, "Not on the board");
  await user.click(popup.getByRole("button", { name: /Favored Enemy/ }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "cast", noQuarry: true })]);
});

test("Tireless previews the rest and rolled amount, and waits for an explicit temporary HP choice", async () => {
  const user = userEvent.setup();
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, play: { ...base.play, tempHp: 12, exhaustion: 2 } });
  expect(previewRest(sheet, { kind: "short", completed: true })).toMatchObject({
    ok: true, changes: [{ label: "Exhaustion", before: 2, after: 1 }],
  });
  const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet, rollDie: () => 4 });
  await user.click(button("Use Tireless"));
  await user.type(screen.getByRole("spinbutton", { name: "d8 result" }), "9");
  expect(button("Spend 1 use")).toBeDisabled();
  await user.click(button("Cancel"));
  expect(recorder.runs).toEqual([]);
  await user.click(button("Use Tireless"));
  await user.click(button("Roll d8"));
  expect(screen.getByText("7 temporary HP")).toBeVisible();
  expect(button("Spend 1 use")).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: /Temporary HP/ }), "keep");
  await user.click(button("Spend 1 use"));
  expect(recorder.runs).toEqual([{ kind: "tireless", roll: 4, tempHp: "keep", poolId: tireless, expected: sheet.revisions }]);
});

test("bound quick sheet rolls without writing vitals and cannot rest", async () => {
  const user = userEvent.setup();
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: boundNeris.context });
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet, rollDie: () => 5 });
  await user.click(button("Roll Tireless"));
  await user.click(button("Roll d8"));
  expect(screen.getByText(/on the combat board/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Spend 1 use" })).toBeNull();
  expect(recorder.runs).toEqual([]);
  expect(previewRest(sheet, { kind: "short", completed: true }).ok).toBe(false);
  expect(previewPcSheetCommand(sheet, { kind: "tireless", roll: 5, poolId: tireless, expected: sheet.revisions }))
    .toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
});

test("armor removes both payments", () => {
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, inventory: [
    { rowId: "plate", name: "Plate Armor", equipped: true, quantity: 1, rules: { category: "heavy armor" } },
  ] });
  const { sourceId, id } = sheet.calculated.spells[0];
  expect(pcCastChoices(sheet, sourceId, id)).toEqual([]);
});

/** An awarded Summon Fey with a free use, on a sheet that already concentrates on something. */
function feyWanderer(change: Parameters<typeof reprojectSheet>[1]) {
  const base = rangerFixture(11);
  const spell = base.build.spellSources[0].spells[0];
  Object.assign(spell, { name: "Summon Fey", level: 3, freeUsePoolId: favored,
    details: { ...spell.details!, castingTime: "1 action", concentration: true } });
  base.build.pools[0].label = "Free Summon Fey";
  const sheet = reprojectSheet(base, change);
  sheet.calculated.spells[0].rangerGrant = "reinforcements";
  return sheet;
}
const spellsTab = () => (
  <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}><SpellsTab layout="compact" /></PcCatalogAdapterContext.Provider>
);
const summoning = () => {
  const popup = within(screen.getByRole("dialog", { name: "Cast Summon Fey" }));
  return { popup, duration: popup.getByRole("combobox", { name: /Duration/ }), free: popup.getByRole("button", { name: /Free Summon Fey/ }),
    slot: popup.getByRole("button", { name: /Level 3 slot/ }) };
};

test("Spells warns of the concentration on the board only while Summon Fey needs it", async () => {
  const user = userEvent.setup();
  const sheet = feyWanderer({ context: boundNeris.context });
  const { recorder } = renderSheet(spellsTab(), { sheet, run: (_command, current) => ({ kind: "ok", sheet: current }) });
  const warning = /End the previous concentration effect on the combat board/;
  for (const payment of ["free", "slot"] as const) {
    await user.click(button("Cast Summon Fey"));
    const { popup, duration, [payment]: pay } = summoning();
    expect(duration).toHaveValue("hour"); // Closing the last dialog cleared its choice.
    expect(pay).toHaveTextContent(warning);
    await user.selectOptions(duration, "minute");
    expect(popup.queryByText(warning)).toBeNull();
    await user.click(pay);
  }
  await user.click(button("Cast Summon Fey"));
  await user.click(summoning().slot);
  expect(recorder.runs).toMatchObject([
    { feyMinute: true, payment: { kind: "freeUse", poolId: favored } }, { feyMinute: true, payment: { kind: "slot", poolId: "slot:3" } },
    { payment: { kind: "slot", poolId: "slot:3" } },
  ]);
  expect(recorder.runs[2]).not.toHaveProperty("feyMinute");
});

test("an ordinary concentration spell warns of the effect on the board on each payment, another spell does not", async () => {
  const user = userEvent.setup();
  const sheet = feyWanderer({ context: boundNeris.context });
  delete sheet.calculated.spells[0].rangerGrant;
  const { unmount } = renderSheet(spellsTab(), { sheet });
  await user.click(button("Cast Summon Fey"));
  for (const pay of within(screen.getByRole("group", { name: "Use" })).getAllByRole("button")) {
    expect(pay).toHaveTextContent("End the previous concentration effect on the combat board");
  }
  unmount();
  sheet.calculated.spells[0].details!.concentration = false;
  renderSheet(spellsTab(), { sheet });
  await user.click(button("Cast Summon Fey"));
  expect(screen.getByRole("dialog", { name: "Cast Summon Fey" })).not.toHaveTextContent("End the previous");
});

test("a refused short cast keeps its duration for the other payment, and the warning on each payment follows it", async () => {
  const user = userEvent.setup();
  const base = rangerFixture(11);
  const classId = "wizard" as PcClassId;
  const sheet = feyWanderer({ play: { ...base.play, wizards: [{ classId, concentrating: true }] } });
  const { recorder } = renderSheet(spellsTab(), { sheet, run: (_command, current) => ({
    kind: "conflict", sheet: { ...current, revisions: { ...current.revisions, play: current.revisions.play + 1 } }, reason: "The character has changed.",
  }) });
  await user.click(button("Cast Summon Fey"));
  expect(summoning().free).toHaveTextContent("Ends your previous Concentration");
  await user.selectOptions(summoning().duration, "minute");
  expect(summoning().free).not.toHaveTextContent("Ends");
  await user.click(summoning().free);
  expect(await screen.findByText(/The character has changed/)).toBeVisible();
  expect(summoning().duration).toHaveValue("minute");
  await user.click(summoning().slot);
  expect(recorder.runs).toMatchObject([
    { feyMinute: true, payment: { kind: "freeUse" } }, { feyMinute: true, payment: { kind: "slot" }, expected: { play: sheet.revisions.play + 1 } },
  ]);
});
