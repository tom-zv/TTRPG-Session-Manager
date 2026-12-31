import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { druidFixture, beast, beasts, cast, run, src, id, use, ws } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { guardianWolf, withHide } from "shared/domain/encounters/dnd5e/pcDruid/guardian.testSupport.js";
import { acquired, shifter } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.testSupport.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { pcCastChoices } from "../play/CastPopover.js";
import { limitedEntries } from "../play/playEntries.js";
import { DruidActions } from "./DruidActions.js";
import { SpellsTab } from "../spells/SpellsTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

test("the Moon summary agrees with the Hardy Wild Shape award", async () => {
  const user = userEvent.setup();
  const sheet = acquired(druidFixture(20, "moon"));
  renderSheet(<DruidActions />, { sheet });
  await user.click(button("Moon"));
  expect(screen.getByText(/Wild Shape · through CR 6.*80 temporary HP/)).toBeVisible();
});

test("Pounce rolls with Advantage, and Primal Wrath keeps the paid rank after the last slot is gone", async () => {
  const user = userEvent.setup();
  const old = use(druidFixture(18, "moon", { warcraft: true }), { kind: "shape", form: "cat" });
  const rolls = [2, 17];
  const { recorder } = renderSheet(<DruidActions />, { sheet: old, rollDie: () => rolls.shift() ?? 1 });
  await user.click(button(/Wild Shape ·/));
  await user.click(screen.getByLabelText("Pounce with Advantage"));
  await user.click(button("Pounce 1d20+10 with Advantage"));
  expect(screen.getByText("2, 17 → 17+10 = 27")).toBeVisible();
  expect(button("Extra Slashing 6d6")).toBeEnabled();
  await user.selectOptions(screen.getByLabelText(/Primal Wrath/), "slot:9");
  await user.click(button(/Slash · 18d6/));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "primalWrath", slot: "slot:9" } });
  await user.click(button("Primal Wrath · Slashing 18d6+4"));
  expect(screen.getByText(/1\+4 = 22/)).toBeVisible();
});

test("the Bear distinguishes a paid regeneration from replacing a larger grant", async () => {
  const user = userEvent.setup();
  const sheet = use(druidFixture(9, "moon", { warcraft: true }), { kind: "shape", form: "bear" });
  const { recorder } = renderSheet(<DruidActions />, { sheet });
  await user.click(button(/Wild Shape ·/));
  await user.click(button("Spend slot 1 · keep 27 temporary HP"));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "regenerate", keepTemp: true, slot: "slot:1" } });
});

test("spreading spores leaves infestation available and the risen Zombie has one melee attack", async () => {
  const user = userEvent.setup();
  const sheet = use(use(druidFixture(14, "spores"), { kind: "symbiosis" }), { kind: "spread" });
  renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button("Spores"));
  expect(screen.queryByRole("button", { name: /Use Halo/ })).toBeNull();
  await user.click(button("Raise Zombie · 1 HP"));
  await user.click(screen.getByText(/Zombie · 1 HP · AC 8/));
  expect(button("Slam · reach 5 ft. 1d20+3")).toBeVisible();
  await user.click(button("Critical Bludgeoning"));
  expect(screen.getByText("Critical · 3 + 3+1 = 7")).toBeVisible();
  expect(button("Undead Fortitude 1d20+3")).toBeEnabled();
  expect(screen.getByText(/Spreading Spores 1 min/)).toBeVisible();
  await user.click(button("Advance effects"));
  expect(screen.getByText(/Symbiotic Entity 9 min · Zombie 59 min/)).toBeVisible();
  expect(button(/Use Halo/)).toBeEnabled();
});

test("Cauterizing Flames can heal the caster using a rolled value or a legal table total", async () => {
  const user = userEvent.setup();
  const sheet = druidFixture(10, "wildfire", { hp: 27 });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button("Wildfire"));
  await user.click(screen.getByLabelText("Apply healing to me"));
  expect(button(/Use reaction · heal/)).toBeDisabled();
  await user.click(button("Heal 2d10+4"));
  expect(screen.getByLabelText("Total rolled")).toHaveValue(10);
  await user.click(button(/Use reaction · heal/));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "cauterize", healing: 10 } });
});

test("the full sheet routes equal Guardian replacements to the board and permits keeping the live HP", async () => {
  const user = userEvent.setup();
  const base = withHide(3);
  const live = reprojectSheet(base, { context: {
    ...base.context, capabilities: { ...base.context.capabilities, liveActions: true },
    authority: { kind: "live", encounterId: 1, instanceId: 0, operationVersion: 8, vitals: { ...base.vitals, tempHp: 66 },
      combat: { conditions: [], deathSaveFailures: 0, deathSaveSuccesses: 0, reactionSpent: false, isConcentrating: false } },
  } });
  const { recorder } = renderSheet(<DruidActions />, { sheet: { ...live, druidBeasts: base.druidBeasts } });
  await user.click(button("Feral Guardian · 1/1"));
  expect(button("Become Guardian Wolf · 1 armor use")).toBeDisabled();
  expect(screen.getByText(/Open this character on the live board/)).toBeVisible();
  await user.click(screen.getByLabelText("Keep 66 temporary HP instead of taking 66"));
  expect(button("Become Guardian Wolf · 1 armor use")).toBeEnabled();
  expect(recorder.runs).toHaveLength(0);
});

test("the Shifter rolls Beasthide before choosing whether to replace existing HP with the combined Hardy grant", async () => {
  const user = userEvent.setup();
  const sheet = run(shifter(), { kind: "setTempHp", hp: 40 });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 4 });
  await user.click(button("Shapechanger · 1/1"));
  expect(screen.queryByRole("button", { name: /^Shift ·/ })).toBeNull();
  await user.click(button("Beasthide 1d6"));
  expect(button("Shift · keep 40 temporary HP")).toBeEnabled();
  await user.click(screen.getByLabelText("Keep 40 temporary HP instead of taking 36"));
  await user.click(button("Shift · gain 36 temporary HP"));
  expect(recorder.runs[0]).toMatchObject({ kind: "druid", action: { kind: "shifting", beasthide: 4 } });
  expect(recorder.runs[0]).not.toMatchObject({ action: { keepTemp: true } });
});

test("Guardian Polymorph pays from the armor, adds its melee bonus once to a critical hit and can end concentration", async () => {
  const user = userEvent.setup();
  const sheet = withHide(3);
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 2, run: (command, current) => {
    const result = applyPcSheetCommand(current, command, { druidBeasts: new Map([[8, guardianWolf]]) });
    if (!result.ok) throw new Error(JSON.stringify(result.issue));
    return { kind: "ok", sheet: reprojectSheet(current, { play: result.change.play, revisions: result.revisions }) };
  } });
  expect(limitedEntries(sheet).some(entry => entry.key === "item:hide:#8")).toBe(false);
  await user.click(button("Feral Guardian · 1/1"));
  await user.click(button("Become Guardian Wolf · 1 armor use"));
  expect(recorder.runs[0]).toMatchObject({ kind: "druid", action: { kind: "guardian", rowId: "hide", beastId: 8 } });
  expect(button("Bite attack 1d20+11")).toBeEnabled();
  expect(button("piercing 1d10+9")).toBeEnabled();
  await user.click(button("Critical piercing"));
  expect(screen.getByText("Critical · 2 + 2+9 = 13")).toBeVisible();
  expect(screen.queryByLabelText(/Deal Radiant/)).toBeNull();
  expect(screen.getByText(/removes its remaining 66 temporary HP/)).toBeVisible();
  await user.click(button("End concentration"));
  expect(await screen.findByText(/can cast Polymorph again at dawn/)).toBeVisible();
});

test("the Hide bonus applies to one melee damage roll, never to a ranged or secondary damage roll", async () => {
  const user = userEvent.setup();
  const wolf = { ...beast, actions: [
    { name: "Claw", actionType: "action", description: "Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Piercing damage plus 3 (1d6) Cold damage." },
    { name: "Spit", actionType: "action", description: "Ranged Attack Roll: +4, range 30 ft. Hit: 5 (1d6 + 2) Acid damage." },
  ] };
  const sheet = use(withHide(2, druidFixture(6, "moon", { known: [wolf] })), { kind: "shape", form: 0 });
  renderSheet(<DruidActions />, { sheet });
  await user.click(button(/Wild Shape ·/));
  const current = within(screen.getByRole("region", { name: "Current Wild Shape" }));
  for (const name of ["Claw attack 1d20+6", "piercing 1d6+4", "cold 1d6", "Spit attack 1d20+4", "acid 1d6+2"]) {
    expect(current.getByRole("button", { name })).toBeEnabled();
  }
});

test("a held Moon Sickle offers one optional healing die for the table without another cast, target write or charge", async () => {
  const user = userEvent.setup();
  const base = druidFixture(3);
  const sheet = reprojectSheet(base, { inventory: [{
    rowId: "gift", itemId: 41, quantity: 1, equipped: true, copy: { attuned: true }, name: "+3 Moon Sickle",
    rules: { castingItem: "sickle", requiresAttunement: true, effects: [{ kind: "spellDc", bonus: 3 }] },
  }] });
  const { recorder, unmount } = renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button("Moon Sickle healing 1d4"));
  expect(screen.getByText("+3 HP")).toBeVisible();
  await user.type(screen.getByLabelText("Spell healing before the bonus"), "13");
  expect(screen.getByText("13 + 3 = 16 HP")).toBeVisible();
  expect(recorder.runs).toEqual([]);
  unmount();
  renderSheet(<DruidActions />, { sheet: use(sheet, { kind: "shape", form: 0 }) });
  expect(screen.queryByRole("region", { name: "Moon Sickle" })).toBeNull();
});

test("Innervate is a distinct payment for prepared spells, never a rechargeable pip", async () => {
  const user = userEvent.setup();
  const druid = druidFixture(10, "moon", { warcraft: true });
  const sheet = use(druid, { kind: "innervate", slot: "slot:5", spellId: id("innervate"), self: true });
  expect(pcCastChoices(sheet, src, id("own")).filter(entry => entry.castLevel === 4).map(entry => entry.payment))
    .toEqual([{ kind: "slot", poolId: "slot:innervate" }, { kind: "slot", poolId: "slot:4" }]);
  expect(limitedEntries(sheet).some(row => row.key === "slot:innervate")).toBe(false);
  const { recorder } = renderSheet(<DruidActions />, { sheet });
  expect(screen.getByText(/Innervate · 1 level 4 slot left/)).toBeInTheDocument();
  await user.click(button(/Wild Shape ·/));
  await user.selectOptions(screen.getByLabelText("Pay with"), id("prowl"));
  await user.selectOptions(screen.getByLabelText("Feral Prowl"), "slot:innervate");
  await user.click(button(/Become Wolf · slot 4/));
  expect(recorder.runs[0]).toMatchObject({ action: { spell: { slot: "slot:innervate" } } });
});

test("on a compact sheet the selected shape has its own checks and attacks, reverting keeps HP and keyboard focus returns", async () => {
  const user = userEvent.setup();
  const wolf = { ...beast, actions: [{ name: "Bite", actionType: "action", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 6 (1d6 + 3) Piercing damage." }] };
  const sheet = druidFixture(6, "moon", { known: [wolf], play: { tempHp: 21 } });
  const { recorder } = renderSheet(<PcSheetFrame layout="compact" tab="play" onTabChange={() => {}} />, { sheet, rollDie: () => 4 });
  const open = button(/Wild Shape · 3/);
  await user.click(open);
  expect(screen.getByRole("checkbox", { name: /Keep 21/ })).toBeChecked();
  await user.click(button(/Become Wolf/));
  const current = within(await screen.findByRole("region", { name: "Current Wild Shape" }));
  expect(current.getByText("Wolf · AC 17")).toBeInTheDocument();
  await user.click(current.getByRole("button", { name: "Bite attack 1d20+5" }));
  expect(current.getByText("4+5 = 9")).toBeInTheDocument();
  await user.click(current.getByRole("button", { name: "Revert" }));
  expect(screen.queryByRole("region", { name: "Current Wild Shape" })).not.toBeInTheDocument();
  expect(recorder.runs).toMatchObject([{ kind: "druid", action: { kind: "shape", form: 0, keepTemp: true } }, { kind: "druid", action: { kind: "leave" } }]);
  await user.keyboard("{Escape}");
  expect(open).toHaveFocus();
});

test("a flying companion appears at level 2 but it cannot be selected as a shape", async () => {
  const user = userEvent.setup();
  const sheet = druidFixture(2, "moon", { known: [] });
  sheet.druidBeasts = [...beasts].map(([id, entry]) => ({ ...entry, id }));
  const { recorder } = renderSheet(<DruidActions />, { sheet, run: (command, current) =>
    ({ kind: "ok", sheet: run(current, command) }) });
  await user.click(button(/Wild Shape ·/));
  expect(screen.queryByRole("option", { name: /Hawk/ })).not.toBeInTheDocument();
  expect(button("Learn Wolf")).toBeEnabled();
  await user.keyboard("{Escape}");
  await user.click(button("Companion"));
  await user.selectOptions(screen.getByLabelText(/Pay for Wild Companion/), "slot");
  await user.click(button("Summon Hawk · slot 1"));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "companion", slot: "slot:1", beastId: 2 } });
  await user.click(button("Dismiss temporarily"));
  expect(await screen.findByRole("button", { name: /Recall/ })).toBeEnabled();
});

test("Natural Recovery has a cast option and the independently priced Short Rest option shows its budget and rejects excess", async () => {
  const user = userEvent.setup();
  const ready = druidFixture(7, "land");
  const free = pcCastChoices(ready, src, id("circle")).find(choice => choice.payment.kind === "freeUse")!;
  expect(free).toBeDefined();
  const sheet = run(run(ready, cast("circle", free.payment)), { kind: "spendPool", amount: 2, poolId: "slot:3" });
  expect(pcCastChoices(sheet, src, id("circle")).some(choice => choice.payment.kind === "freeUse")).toBe(false);
  const { recorder } = renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(button("Short rest"));
  const dialog = within(screen.getByRole("dialog", { name: "Short rest" }));
  const recovery = within(dialog.getByRole("group", { name: /Natural Recovery/ }));
  const count = recovery.getByRole("spinbutton");
  await user.clear(count);
  await user.type(count, "2");
  expect(dialog.getByRole("alert")).toHaveTextContent(/fewer slot levels/);
  await user.clear(count);
  await user.type(count, "1");
  await user.click(dialog.getByRole("button", { name: "Finish short rest" }));
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { naturalRecovery: { slots: [{ poolId: "slot:3", amount: 1 }] } } }]);
});

test("a stowed Star Map separates its grant from an ordinary copy in Spells", () => {
  const sheet = use(druidFixture(6, "stars"), { kind: "starMap", form: 5, held: false });
  renderSheet(<SpellsTab layout="compact" />, { sheet });
  expect(screen.getByText("Star Map stowed")).toBeInTheDocument();
  expect(screen.getByText("Hold your Star Map first")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Cast Cure Wounds" })).toHaveLength(1);
});

test("the one Wild Shape remaining cannot power two emanations, and using it unlocks slot exchange", async () => {
  const user = userEvent.setup();
  const sheet = run(druidFixture(14, "sea"), { kind: "spendPool", amount: 2, poolId: ws });
  const { recorder } = renderSheet(<DruidActions />, { sheet });
  await user.click(button("Sea"));
  const target = screen.getByRole("combobox", { name: /Oceanic Gift/ });
  await user.selectOptions(target, "both");
  expect(button("Manifest · 2 Wild Shape uses")).toBeDisabled();
  await user.selectOptions(target, "self");
  await user.click(button("Manifest · 1 Wild Shape use"));
  await user.keyboard("{Escape}");
  await user.click(button("Fury & slots"));
  await user.click(button("Regain 1 Wild Shape"));
  expect(recorder.runs).toMatchObject([{ action: { kind: "sea", target: "self" } }, { action: { kind: "resurgence", slot: "slot:1" } }]);
});

test("Long Rest sets the selected omen, then the player can spend a use", async () => {
  const user = userEvent.setup();
  const sheet = use(druidFixture(10, "stars"), { kind: "starMap", held: true, form: 5 });
  const { recorder } = renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet, rollDie: () => 3 });
  await user.click(button("Long rest"));
  await user.click(button("Roll omen"));
  expect(screen.getByText("Woe (−1d6)")).toBeVisible();
  await user.click(button("Finish long rest"));
  await user.click(button("Stars"));
  await user.click(button("Use Woe"));
  expect(recorder.runs).toMatchObject([{ rest: { druidOmen: "woe" } }, { action: { kind: "omen" } }]);
});
test("a familiar can use Ink Cloud independently, but Tentacles never becomes an attack control", async () => {
  const user = userEvent.setup();
  const octopus = { ...beast, cr: 0, name: "Octopus", actions: [
    { name: "Ink Cloud (1/Day)", actionType: "reaction", description: "Release ink." },
    { name: "Tentacles", actionType: "action", description: "Melee Attack Roll: +4, reach 5 ft. Hit: 1 Bludgeoning damage." },
  ] };
  const sheet = druidFixture(6, "shepherd", { play: { druid: {
    classId: druidFixture().build.classes[0].id, known: [], familiar: { beast: octopus, hp: 3 },
  } } });
  const { recorder } = renderSheet(<DruidActions />, { sheet });
  await user.click(button("Octopus"));
  expect(screen.queryByText(/Tentacles/)).not.toBeInTheDocument();
  await user.click(button("Use Ink Cloud · 1/1"));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "beastUse", actor: "familiar", index: 0 } });
  expect(screen.getByText("Ink Cloud returns on a Long Rest.")).toBeVisible();
});

test("a board restriction blocks the Druid’s reactions but leaves a familiar’s reaction and Wild Shape available", async () => {
  const user = userEvent.setup();
  const base = druidFixture(6, "spores");
  const familiar = { ...beast, name: "Octopus", actions: [{ name: "Ink Cloud (1/Day)", actionType: "reaction", description: "Release ink." }] };
  const sheet = reprojectSheet(base, {
    play: { ...base.play, druid: { ...base.play.druid!, familiar: { beast: familiar, hp: 3 } } },
    context: { ...base.context, capabilities: { ...base.context.capabilities, liveActions: true },
      authority: { kind: "live", encounterId: 1, instanceId: 0, operationVersion: 8, vitals: base.vitals,
        combat: { conditions: [], deathSaveFailures: 0, deathSaveSuccesses: 0, reactionSpent: false, isConcentrating: false } } },
  });
  const reactions = { name: sheet.entity.name, spent: false, seen: { start: 3, count: 0 }, locked: false, blockedReason: "Reaction blocked.",
    use: async () => ({ kind: "ok" as const, sheet }) };
  renderSheet(adapter => <PcSheetAdapterContext.Provider value={{ ...adapter, reactions, druidBoard: true }}>
    <DruidActions />
  </PcSheetAdapterContext.Provider>, { sheet });
  await user.click(button("Spores"));
  expect(button("Use Halo reaction")).toBeDisabled();
  expect(button(/Awaken spores/)).toBeEnabled();
  await user.keyboard("{Escape}");
  await user.click(button("Octopus"));
  expect(button("Use Ink Cloud · 1/1")).toBeEnabled();
});

test("a spent Web permits only one recharge attempt at turn start and supports a table d6", async () => {
  const user = userEvent.setup();
  const spider = { ...beast, name: "Giant Spider", actions: [
    { name: "Web (Recharge 5-6)", actionType: "action", description: "DEX save." },
  ] };
  const sheet = use(druidFixture(8, "land", { known: [spider] }), { kind: "shape", form: 0 });
  renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button(/^Wild Shape ·/));
  await user.click(button("Use Web · 1/1"));
  expect(screen.queryByLabelText("Recharge roll")).not.toBeInTheDocument();
  await user.click(button("Start next turn"));
  await user.click(button("Recharge Web 1d6"));
  await user.click(button("Record failed recharge"));
  expect(screen.queryByLabelText("Recharge roll")).not.toBeInTheDocument();
  await user.click(button("Start next turn"));
  await user.type(screen.getByLabelText("Recharge roll"), "5");
  await user.click(button("Restore Web"));
  expect(button("Use Web · 1/1")).toBeEnabled();
});
test("Pounce spends one Step and ends Feral Prowl after rolling with Advantage, preserving that hit's dice", async () => {
  const user = userEvent.setup();
  const ready = druidFixture(18, "moon", { warcraft: true, play: { exhaustion: 1 } });
  const prowling = use(ready, { kind: "shape", form: "cat", spell: { spellId: id("prowl"), slot: "slot:2" } });
  const sheet = use(prowling, { kind: "step" });
  const rolls = [9, 16, 5];
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => rolls.shift() ?? 1 });
  await user.click(button(/Wild Shape ·/));
  expect(screen.getByText("The roll ends Moonlight Step Advantage and Feral Prowl.")).toBeVisible();
  await user.click(button("Pounce 1d20+8 with Advantage"));
  expect(recorder.runs).toMatchObject([{ kind: "druid", action: { kind: "stepAttack" } }]);
  expect(screen.getByText("9, 16 → 16+8 = 24")).toBeVisible();
  expect(screen.queryByText(/Invisible for up to 1 minute/)).toBeNull();
  expect(button("Extra Slashing 6d6")).toBeEnabled();
  await user.click(button("Pounce 1d20+8"));
  expect(screen.getByText("5+8 = 13")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Extra Slashing/ })).toBeNull();
  expect(recorder.runs).toHaveLength(1);
});

test("an enemy who can see the prowling Cat denies Advantage, but the attack still ends Invisibility", async () => {
  const user = userEvent.setup();
  const sheet = use(druidFixture(10, "moon", { warcraft: true }),
    { kind: "shape", form: "cat", spell: { spellId: id("prowl"), slot: "slot:2" } });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 4 });
  await user.click(button(/Wild Shape ·/));
  expect(button("Pounce 1d20+8 with Advantage")).toBeEnabled();
  await user.click(screen.getByLabelText("Target can see me"));
  await user.click(button("Pounce 1d20+8"));
  expect(recorder.runs).toMatchObject([{ kind: "druid", action: { kind: "endSpell" } }]);
  expect(screen.getByText("4+8 = 12")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Extra Slashing/ })).toBeNull();
  expect(screen.queryByLabelText("Target can see me")).toBeNull();
});

test("a Beast attack consumes Moonlight Step even if Disadvantage cancels the extra die", async () => {
  const user = userEvent.setup();
  const wolf = { ...beast, actions: [
    { name: "Bite", actionType: "action", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 5 (1d6 + 2) Piercing damage." },
  ] };
  const sheet = use(use(druidFixture(14, "moon", { known: [wolf] }), { kind: "shape", form: 0 }), { kind: "step" });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 4 });
  await user.click(button(/Wild Shape ·/));
  const current = within(screen.getByLabelText("Current Wild Shape"));
  expect(current.getByRole("button", { name: "Bite attack 1d20+5 with Advantage" })).toBeEnabled();
  await user.click(current.getByLabelText("Disadvantage on this attack"));
  await user.click(current.getByRole("button", { name: "Bite attack 1d20+5" }));
  expect(recorder.runs).toMatchObject([{ kind: "druid", action: { kind: "stepAttack" } }]);
  expect(current.getByText("4+5 = 9")).toBeVisible();
  expect(current.queryByText(/Moonlight Step Advantage/)).toBeNull();
});
