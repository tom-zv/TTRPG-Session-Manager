import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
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
const consecrated = { owner: "knight" as PcClassId, spells: [{ name: "Consecration", detail: "Ground", rounds: 7, focus: true }] };

test.each([false, true])("Spells names what Summon Fey ends only while it needs concentration (bound %s)", async bound => {
  const user = userEvent.setup();
  const base = rangerFixture(11);
  const sheet = feyWanderer({ context: bound ? boundNeris.context : base.context, play: { ...base.play, ...(!bound && { paladin: consecrated }) } });
  const { recorder } = renderSheet(spellsTab(), { sheet, run: (_command, current) => ({ kind: "ok", sheet: current }) });
  const warning = bound ? /End the previous concentration effect on the combat board/ : /Ends Consecration/;
  for (const payment of ["free", "slot"] as const) {
    await user.click(button("Cast Summon Fey"));
    const { popup, duration, [payment]: pay } = summoning();
    expect(duration).toHaveValue("hour"); // Closing the last dialog cleared its choice.
    expect(popup.getByText(warning)).toBeVisible();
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
