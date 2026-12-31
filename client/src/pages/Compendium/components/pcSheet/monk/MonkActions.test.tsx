import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcClassId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { held, sheetOf, use } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { monkDamage } from "shared/domain/encounters/dnd5e/pcMonk/concentration.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { PlayTab } from "../play/PlayTab.js";
import { CatalogSpellPreviews } from "../play/SpellActionPreview.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { MonkActions } from "./MonkActions.js";

beforeEach(() => {
  installMatchMedia(380);
  installLayoutApis();
});

const sheet = sheetOf(held(10, undefined, ["patient", "heightened", "deflect", "flurry", "fall"]));
async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Monk actions/ }));
  return within(screen.getByRole("dialog", { name: "Monk actions" }));
}

test("a linked spell with no stored details warns before spending the slot that ends Darkness", async () => {
  const spell: SpellSummary = {
    id: 34, name: "Bless", source: "XPHB", level: 1, school: "enchantment", ritual: false, concentration: true,
    castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: true },
    classes: ["cleric"], damageTypes: [], saves: [], aliases: [],
  };
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [spell] })));
  const build = held(5, "shadow", ["darkness"]);
  build.playChoices = { actions: { "spell:source:bless": true } };
  const classId = "cleric" as PcClassId;
  const origin = { name: "Cleric" };
  build.classes.push({ id: classId, level: 1, origin, hitDie: 8, spellcasting: "full" });
  build.spellSources.push({ id: "source" as PcSpellSourceId, classId, origin, spells: [{
    id: "bless" as PcSpellId, name: spell.name, source: spell.source, spellId: spell.id, level: 1, availability: "alwaysPrepared",
  }] });
  const dark = use(sheetOf(build, {}, ["monk", "cast"]), "darkness", "cast");
  renderSheet(<CatalogSpellPreviews><PlayTab layout="wide" /></CatalogSpellPreviews>, {
    sheet: dark, providers: { user: testUser(), campaigns: [testCampaign()] },
  });
  await userEvent.setup().click(await screen.findByRole("button", { name: "Cast Bless" }));
  const popup = within(screen.getByRole("dialog", { name: "Cast Bless" }));
  expect(await popup.findByRole("button", { name: /Ends Darkness/ })).toBeVisible();
});

test("Play offers distinct free and paid options with their actual dice, costs and ongoing effects", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet, rollDie: sides => sides - 2 });
  const dialog = await open(user);
  await user.selectOptions(dialog.getByLabelText("Turn action"), "patient");
  const choice = dialog.getByLabelText("Option");
  expect(within(choice).getAllByRole("option").map(row => row.textContent)).toEqual(["Disengage · Free", "Disengage + Dodge · 1 Focus"]);
  await user.selectOptions(choice, "dodge");
  expect(dialog.getByText("focus-points 10 → 9")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Roll and use Patient Defense" }));
  expect(recorder.runs).toEqual([{ kind: "monk", action: "patient", option: "dodge", rolls: [6, 6], expected: sheet.revisions }]);
  expect(dialog.getByRole("status")).toHaveTextContent("Temporary HP 0 → 12");
  expect(dialog.getByText("Focus 9/10")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Start my next turn" }));
  expect(dialog.queryByRole("region", { name: "Active Monk effects" })).not.toBeInTheDocument();
});

test("Open Hand can follow a rolled hit and still use the remaining Flurry strike", async () => {
  const user = userEvent.setup();
  const novice = sheetOf(held(3, "open", ["flurry", "technique"]));
  const { recorder } = renderSheet(<MonkActions />, { sheet: novice, rollDie: () => 4 });
  const dialog = await open(user);
  const click = (name: string) => user.click(dialog.getByRole("button", { name }));
  await user.selectOptions(dialog.getByLabelText("Turn action"), "flurry");
  await click("Use Flurry of Blows");
  await click("Flurry strike · 2 remaining");
  await user.type(dialog.getByLabelText(/Target/), "Moth");
  await click("Roll and use Flurry strike");
  await click("Open Hand Technique · last hit");
  await click("Use Open Hand Technique");
  expect(dialog.getByRole("region", { name: "Active Monk effects" })).toHaveTextContent("No Opportunity Attacks · Moth");
  await click("Flurry strike · 1 remaining");
  expect(dialog.getByLabelText(/Target/)).toHaveValue("");
  await user.selectOptions(dialog.getByLabelText("Option"), "miss");
  await click("Use Flurry strike");
  expect(recorder.runs).toMatchObject([
    { action: "flurry" }, { action: "flurryStrike", target: "Moth", rolls: [4] },
    { action: "technique", option: "addle" }, { action: "flurryStrike", option: "miss" },
  ]);
  expect(dialog.queryByText(/last hit/)).not.toBeInTheDocument();
  await click("Effects");
  await click("End selected effect");
  expect(recorder.runs.at(-1)).toMatchObject({ action: "end", option: "addle-moth" });
  expect(dialog.queryByLabelText("Effects action")).not.toBeInTheDocument();
  expect(dialog.getByText("Focus 2/3")).toBeVisible();
  await click("Turn");
  expect(dialog.getByLabelText("Turn action")).toBeEnabled();
});

test("a Monk can take a new, lower temporary HP result without stacking it", async () => {
  const user = userEvent.setup();
  const protectedMonk = sheetOf(sheet.build, { play: { ...sheet.play, tempHp: 15 } });
  const { recorder } = renderSheet(<MonkActions />, { sheet: protectedMonk, rollDie: () => 3 });
  const dialog = await open(user);
  await user.selectOptions(dialog.getByLabelText("Turn action"), "patient");
  expect(dialog.queryByLabelText("Temporary HP")).not.toBeInTheDocument();
  await user.selectOptions(dialog.getByLabelText("Option"), "dodge");
  await user.selectOptions(dialog.getByLabelText("Temporary HP"), "replace");
  await user.click(dialog.getByRole("button", { name: "Roll and use Patient Defense" }));
  expect(recorder.runs).toMatchObject([{ temporaryHp: "replace", rolls: [3, 3] }]);
  expect(dialog.getByRole("status")).toHaveTextContent("Temporary HP 15 → 6");
});

test("two incoming hits surface the next save on Play, then one Focus reroll, and a separate failure", async () => {
  const user = userEvent.setup();
  const dark = use(sheetOf(held(14, "shadow", ["disciplined", "darkness"])), "darkness", "cast");
  const pending = sheetOf(dark.build, { play: monkDamage(monkDamage(dark.play, 27), 5) });
  const rolls = [1, 20];
  const { recorder } = renderSheet(<MonkActions />, { sheet: pending, rollDie: () => rolls.shift()! });
  expect(screen.getByRole("button", { name: /Monk actions/ })).toHaveTextContent("Concentration DC 13");
  const dialog = await open(user);
  expect(dialog.getByLabelText("Defense action")).toHaveValue("concentration");
  expect(dialog.getByText("2 saves left")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Roll and use Concentration" }));
  expect(dialog.getByLabelText("Option")).toHaveValue("reroll");
  expect(dialog.getByText("focus-points 13 → 12")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Roll and use Concentration" }));
  expect(dialog.getByRole("status")).toHaveTextContent("Next save DC 10");
  expect(dialog.getByText("Focus 12/14")).toBeVisible();
  await user.selectOptions(dialog.getByLabelText("Option"), "failure");
  await user.click(dialog.getByRole("button", { name: "Use Concentration" }));
  expect(dialog.getByRole("status")).toHaveTextContent("Darkness ended");
  expect(dialog.queryByRole("region", { name: "Active Monk effects" })).not.toBeInTheDocument();
  expect(recorder.runs).toMatchObject([{ option: "roll", rolls: [1] }, { option: "reroll", rolls: [20] }, { option: "failure" }]);
});

test("at the exact damage threshold, a single HP adjustment spends one Focus to stay standing", async () => {
  const user = userEvent.setup();
  const monk = sheetOf(held(11, "death", ["masteryDeath"]), {
    currentHp: 5, play: { ...sheet.play, tempHp: 4 },
  }, ["damage", "setHp", "monk"]);
  const { recorder } = renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} />, { sheet: monk });
  const amount = screen.getByRole("spinbutton", { name: "Amount" });
  await user.type(amount, "8");
  expect(screen.queryByRole("button", { name: /^Mastery of Death/ })).not.toBeInTheDocument();
  await user.clear(amount);
  await user.type(amount, "9");
  expect(screen.getByRole("button", { name: "Damage" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: /Mastery of Death · take 9 damage/ }));
  expect(recorder.runs).toEqual([{ kind: "monk", action: "masteryDeath", option: "prevent", incoming: 9, expected: monk.revisions }]);
  expect(await screen.findByLabelText(/^Hit points 1 \/ \d+\. Edit vitals/)).toBeVisible();
  expect(amount).toHaveValue(null);
});

test("Improved Shadow Step leads straight to one unarmed strike with Advantage", async () => {
  const user = userEvent.setup();
  const shadow = sheetOf(held(11, "shadow", ["shadowStep", "improvedStep"]));
  const { recorder } = renderSheet(<MonkActions />, { sheet: shadow, rollDie: () => 4 });
  const dialog = await open(user);
  const click = (name: string) => user.click(dialog.getByRole("button", { name }));
  await click("Subclass");
  await user.selectOptions(dialog.getByLabelText("Option"), "improved");
  await click("Use Shadow Step");
  await click("Shadow Step · immediate strike");
  expect(dialog.getByText(/Attack \+.*Advantage from Shadow Step/)).toBeVisible();
  await click("Roll and use Shadow Step attack");
  expect(recorder.runs.at(-1)).toMatchObject({ action: "shadowAttack", option: "damage", rolls: [4] });
  expect(dialog.getByText("Focus 10/11")).toBeVisible();
  expect(dialog.queryByRole("region", { name: "Active Monk effects" })).not.toBeInTheDocument();
});

test("Shadow Arts names the Darkvision recipient and explains a shortfall when there is one Focus left", async () => {
  const user = userEvent.setup();
  const shadow = sheetOf(held(3, "olderShadow", ["shadowArts"]));
  renderSheet(<MonkActions />, { sheet: shadow });
  const dialog = await open(user);
  await user.click(dialog.getByRole("button", { name: "Subclass" }));
  await user.selectOptions(dialog.getByLabelText("Option"), "Darkvision");
  await user.type(dialog.getByLabelText("Target (defaults to you)"), "Rook");
  await user.click(dialog.getByRole("button", { name: "Use Shadow Arts" }));
  expect(dialog.getByRole("region", { name: "Active Monk effects" })).toHaveTextContent("Rook");
  expect(dialog.getByText("focus-points · need 2, have 1")).toBeVisible();
  expect(dialog.getByRole("button", { name: "Use Shadow Arts" })).toBeDisabled();
});

test("Darkness warns about an existing board concentration before the first Focus is spent", async () => {
  const user = userEvent.setup();
  const { authority } = boundNeris.context;
  if (authority.kind !== "live") throw new Error("Expected a live board");
  const monk = sheetOf(held(3, "shadow", ["darkness"]));
  const live = reprojectSheet(monk, { context: { ...monk.context, authority: {
    ...authority, combat: { ...authority.combat, isConcentrating: true },
  } } });
  const { recorder } = renderSheet(<MonkActions />, { sheet: live });
  const dialog = await open(user);
  await user.click(dialog.getByRole("button", { name: "Subclass" }));
  expect(dialog.getByText(/previous concentration effect on the combat board/)).toBeVisible();
  expect(recorder.runs).toHaveLength(0);
});

test("each extra Water Whip die quotes the variable price once", async () => {
  const user = userEvent.setup();
  renderSheet(<MonkActions />, { sheet: sheetOf(held(3, "four", ["disciplines", "whip"])) });
  const dialog = await open(user);
  await user.click(dialog.getByRole("button", { name: "Subclass" }));
  const options = within(dialog.getByLabelText("Option")).getAllByRole("option");
  expect(options.map(row => row.textContent)).toEqual(["3d10 · 2 Focus", "4d10 · 3 Focus"]);
});

test("manual reduction leads to a separate paid decision only once the hit reaches zero", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<MonkActions />, { sheet });
  const dialog = await open(user);
  await user.click(dialog.getByRole("button", { name: "Defense" }));
  await user.selectOptions(dialog.getByLabelText("Option"), "ranged");
  await user.type(dialog.getByLabelText("Incoming damage"), "18");
  const reduction = dialog.getByLabelText(/Reduction · 1d10/);
  await user.type(reduction, "11");
  const press = dialog.getByRole("button", { name: "Use Deflect Attacks" });
  expect(press).toBeDisabled();
  await user.clear(reduction);
  await user.type(reduction, "5");
  await user.click(press);
  expect(dialog.getByText("Focus 10/10")).toBeVisible();
  await user.selectOptions(dialog.getByLabelText("Defense action"), "redirectDamage");
  await user.type(dialog.getByLabelText(/Damage · 2d8/), "3 4");
  await user.click(dialog.getByRole("button", { name: "Use Redirect damage" }));
  expect(dialog.getByText("Focus 9/10")).toBeVisible();
  expect(recorder.runs).toMatchObject([{ rolls: [5], incoming: 18 }, { action: "redirectDamage", rolls: [3, 4] }]);
});

test.each([true, false])("live Deflect uses the board payment and an explicit exception when spent (%s)", async spent => {
  const user = userEvent.setup();
  const live = reprojectSheet(sheet, { context: { ...sheet.context, authority: boundNeris.context.authority } });
  const use = vi.fn().mockResolvedValue({ kind: "ok", sheet: live });
  const { recorder } = renderSheet(adapter => (
    <PcSheetAdapterContext.Provider value={{ ...adapter, reactions: { name: "Aster", spent, seen: { start: 3, count: Number(spent) }, locked: false, use } }}>
      <MonkActions />
    </PcSheetAdapterContext.Provider>
  ), { sheet: live, rollDie: () => 6 });
  const dialog = await open(user);
  await user.click(dialog.getByRole("button", { name: "Defense" }));
  await user.type(dialog.getByLabelText("Incoming damage"), "19");
  await user.click(dialog.getByRole("button", { name: spent ? "Review exception" : "Roll and use Deflect Attacks" }));
  expect(use).toHaveBeenCalledTimes(spent ? 0 : 1);
  if (spent) await user.click(dialog.getByRole("button", { name: "Use anyway" }));
  expect(use).toHaveBeenCalledWith("deflect", {
    key: "deflect", override: spent, expected: { build: 0, play: 0, reaction: { start: 3, count: Number(spent) } },
    payment: { kind: "monk", action: "deflect", option: "melee", inventory: 0, incoming: 19, rolls: [6] },
  });
  expect(recorder.runs).toEqual([]);
});

test("the quick sheet's reaction row opens the Defense option before spending anything", async () => {
  const user = userEvent.setup();
  const live = reprojectSheet(sheet, { context: { ...sheet.context, authority: boundNeris.context.authority } });
  const use = vi.fn().mockResolvedValue({ kind: "ok", sheet: live });
  renderSheet(adapter => (
    <PcSheetAdapterContext.Provider value={{ ...adapter, reactions: { name: "Aster", spent: false, seen: { start: 3, count: 0 }, locked: false, use } }}>
      <PlayTab layout="compact" variant="quick" />
    </PcSheetAdapterContext.Provider>
  ), { sheet: live, rollDie: () => 6 });
  await user.click(screen.getByRole("button", { name: "Use deflect · Reaction" }));
  expect(use).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole("dialog", { name: "Monk actions" }));
  expect(dialog.getByLabelText("Defense action")).toHaveValue("deflect");
  await user.type(dialog.getByLabelText("Incoming damage"), "12");
  await user.click(dialog.getByRole("button", { name: "Roll and use Deflect Attacks" }));
  expect(use).toHaveBeenCalledWith("deflect", expect.objectContaining({
    payment: { kind: "monk", action: "deflect", option: "melee", inventory: 0, incoming: 12, rolls: [6] },
  }));
});
