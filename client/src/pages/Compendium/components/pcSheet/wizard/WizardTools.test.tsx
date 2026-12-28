import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { PcFeatureId, PcManualPoolId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { WIZARD_MARK } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { NERIS_IDS as ids, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { applyLocally, renderSheet } from "../testSupport/renderSheet.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { RestDialog } from "../rest/RestDialog.js";
import { PlayTab } from "../play/PlayTab.js";
import { classSpellAsk } from "../build/classSpells.js";

beforeEach(() => {
  installMatchMedia(375);
  installLayoutApis();
});

const webId = "web" as PcSpellId;
const ward = "arcane-ward" as PcManualPoolId;

function abjurer() {
  const { build, play, context } = structuredClone(nerisVoss);
  context.capabilities.commands.push("wizard", "wizardBook", "damage");
  const entry = build.classes[0];
  entry.origin = { name: "Wizard", catalogId: 200, choices: [], applied: [WIZARD_MARK + "wizard"] };
  entry.subclass = { name: "Abjurer", applied: [WIZARD_MARK + "abjurer"] };
  entry.level = 5;
  entry.rules = { arcaneRecovery: true, spellcasting: { ability: "int", preparation: "prepared", progression: "full", cantripsByLevel: [3, 3, 3, 4, 4],
    countByLevel: [4, 5, 6, 7, 9], bookByLevel: [6, 2, 2, 2, 2], allowLowerBookLevels: true } };
  for (const key of ["ward", "memorize", "ritualAdept"]) build.features.push({
    id: key as PcFeatureId, name: key, source: { name: key, applied: [WIZARD_MARK + key] }, classId: ids.wizard, choices: [], category: "class",
    paragraphs: [], ...(key === "ward" && { poolIds: [ward] }),
  });
  build.pools.push({ id: ward, label: "Arcane Ward", capacity: 1, source: { name: "ward" }, resourceKey: "arcane-ward",
    scaling: { kind: "fixed", amount: 1, classId: ids.wizard }, recovery: [{ kind: "all", on: "long" }] });
  build.spellSources[1].spells.find(row => row.id === ids.hex)!.availability = "preparable";
  play.preparedSpellIds.push(ids.hex);
  const book = build.spellSources[0];
  book.spells.push({ id: webId, name: "Web", spellId: 201, level: 2, availability: "preparable", inSpellbook: true });
  book.spells.find(row => row.id === ids.shield)!.magic = { school: "abjuration", castingUnit: "reaction", damage: [] };
  return reprojectSheet(nerisVoss, { build, play, context });
}

function RestAndSpells() {
  const [open, setOpen] = useState(true);
  return <>
    <RestDialog kind={open ? "short" : null} onClose={() => setOpen(false)} />
    <SpellsTab layout="compact" />
  </>;
}

test("a short rest opens Memorize Spell, exchanges one spell and keeps the Warlock list separate", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<RestAndSpells />, { sheet: abjurer() });
  await user.click(screen.getByRole("checkbox", { name: /Swap one spell/ }));
  await user.click(screen.getByRole("button", { name: "Finish short rest" }));
  const book = within(await screen.findByRole("dialog", { name: /Wizard/ }));
  expect(book.queryByText("Hex")).toBeNull();
  const swap = book.getByRole("button", { name: "Swap spells" });
  await user.click(book.getByRole("checkbox", { name: "Shield" }));
  expect(book.getByRole("checkbox", { name: "Burning Hands" })).toBeDisabled();
  expect(swap).toBeDisabled();
  await user.click(book.getByRole("checkbox", { name: "Web" }));
  await user.click(swap);
  expect(await book.findByText(/One prepared spell exchanged/)).toBeVisible();
  expect(recorder.runs).toEqual([
    expect.objectContaining({ kind: "rest" }),
    expect.objectContaining({ kind: "wizard", classId: ids.wizard, action: { kind: "prepare", spells: [ids.burningHands, ids.detectMagic, ids.mistyStep, webId] } }),
  ]);
  await user.click(book.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Cast Web" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Cast Shield" })).toBeNull();
  expect(screen.getByRole("button", { name: "Cast Hex" })).toBeVisible();
});

test("a cast can create a ward and its owner sees the cost in the quick reader", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<><SpellsTab layout="compact" /><PlayTab layout="compact" variant="quick" /></>, { sheet: abjurer() });
  await user.click(screen.getAllByRole("button", { name: "Cast Shield" })[0]);
  await user.click(screen.getByText("Wizard options"));
  await user.click(screen.getByRole("checkbox", { name: /Create Arcane Ward/ }));
  await user.click(screen.getByRole("button", { name: /^Cast with/ }));
  expect(recorder.runs).toHaveLength(1);
  expect(recorder.runs[0]).toMatchObject({ kind: "cast", spellId: ids.shield, wizard: { classId: ids.wizard, createWard: true } });
  await user.click(await screen.findByRole("button", { name: /Abjurer · Ward 14\/14/ }));
  const book = within(screen.getByRole("dialog", { name: /Wizard/ }));
  await user.clear(book.getByLabelText("Damage before defenses"));
  await user.type(book.getByLabelText("Damage before defenses"), "10");
  await user.click(book.getByLabelText("Resistance"));
  expect(book.getByText(/5 absorbed · 9 ward HP left/)).toBeVisible();
  await user.click(book.getByRole("button", { name: "Apply to ward and HP" }));
  expect(await book.findByText(/Arcane Ward · 9 \/ 14 HP/)).toBeVisible();
});

test("the spellbook filters by class and printing, quotes the scroll check and sends only a deliberate payment", async () => {
  const user = userEvent.setup();
  const catalog = createFakeCatalog({ spellLists: { 200: [31, 32, 33, 201] }, spells: [
    spellSummary(31, "Alarm", 1, ["Wizard"], { source: "XPHB", origin: "imported" }),
    spellSummary(32, "Wish", 9, ["Wizard"], { source: "XPHB", origin: "imported" }),
    spellSummary(33, "House Spell", 1, ["Wizard"], { origin: "homebrew" }),
    spellSummary(201, "Web", 2, ["Wizard"], { source: "XPHB", origin: "imported" }),
  ] });
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="compact" /></PcCatalogAdapterContext.Provider>,
    { sheet: abjurer(), run: (command, sheet) => ({ kind: "conflict", reason: command.kind === "wizardBook" ? "Book changed" : "Unexpected command", sheet }) });
  await user.click(screen.getByRole("button", { name: "Spellbook" }));
  await user.click(screen.getByRole("button", { name: "Copy spell" }));
  await user.selectOptions(screen.getByLabelText("Copy from"), "scroll");
  const selection = screen.getByLabelText("New book spell");
  expect(within(selection).getAllByRole("option")).toHaveLength(2);
  await user.selectOptions(selection, "31");
  expect(screen.getByText(/DC 11/)).toBeVisible();
  await user.type(screen.getByLabelText("Arcana check total"), "9");
  expect(recorder.runs).toEqual([]);
  await user.click(screen.getByRole("button", { name: /Record failed attempt · pay 50 GP/ }));
  expect(recorder.runs[0]).toMatchObject({ kind: "wizardBook", classId: ids.wizard,
    action: { kind: "copy", spellId: 31, from: "scroll", arcana: 9, payment: "purse" } });
  expect(await screen.findByText(/Book changed/)).toBeVisible();
});

test("this level's school award can be prepared and an always-prepared grant returns a place on the same level", () => {
  const { build: before, play } = abjurer();
  const build = structuredClone(before);
  const spells = build.spellSources[0].spells;
  const shield = spells.find(row => row.id === ids.shield)!;
  shield.spellId = 207;
  spells.push({ ...shield, availability: "alwaysPrepared", inSpellbook: undefined, id: "grant" as PcSpellId });
  spells.push({ ...shield, name: "Alarm", spellId: 208, id: "savant" as PcSpellId });
  const modifiers = Object.fromEntries(Object.keys(nerisVoss.calculated.abilities).map(key => [key, 1])) as Parameters<typeof classSpellAsk>[3];
  const ask = classSpellAsk(build.classes[0], build, before, modifiers, play.preparedSpellIds);
  expect(ask?.book?.prepare).toBe(6);
  expect(ask?.book?.available.map(row => row.label)).toEqual(["Web", "Alarm"]);
  const outside: PcSheet = abjurer();
  outside.build.spellSources[1].spells[0].spellId = 209;
  expect(classSpellAsk(outside.build.classes[0], outside.build, outside.build, modifiers, outside.play.preparedSpellIds)?.held).not.toContain(209);
});

test("level-up offers unprepared pages from an attuned book without consuming a level award or a cantrip", () => {
  const base = abjurer();
  const book = { name: "Crystalline Chronicle", rowId: "chronicle", quantity: 1, equipped: true, copy: { attuned: true as const },
    rules: { wizardBook: "chronicle" as const }, wizardPages: [
      { name: "Sending", spellId: 301, level: 3, magic: { school: "divination", castingUnit: "action" as const, damage: [] } },
      { name: "Message", spellId: 302, level: 0, magic: { school: "transmutation", castingUnit: "action" as const, damage: [] } },
    ] };
  const sheet = reprojectSheet(base, { inventory: [book] });
  const page = sheet.calculated.spells.find(spell => spell.name === "Sending")!;
  const modifiers = { str: 0, dex: 0, con: 2, int: 4, wis: 0, cha: 1 };
  const ask = (input: PcSheet) => classSpellAsk(input.build.classes[0], input.build, input.build, modifiers,
    input.play.preparedSpellIds, undefined, undefined, input)!;
  expect(ask(sheet).cantrips).toBe(ask(base).cantrips);
  expect(ask(sheet).spells).toBe(2);
  expect(ask(sheet).held).not.toContain(301);
  expect(ask(sheet).book?.available.map(row => row.label)).toEqual(["Web", "Sending"]);
  const prepared = reprojectSheet(sheet, { play: { ...sheet.play, preparedSpellIds: [...sheet.play.preparedSpellIds, page.id] } });
  expect(ask(prepared).book?.prepare).toBe(4);
  expect(ask(prepared).book?.available.map(row => row.label)).toEqual(["Web"]);
  const lost = reprojectSheet(prepared, { inventory: [] });
  expect(ask(lost).book?.prepare).toBe(5);
  expect(ask(lost).book?.available.map(row => row.label)).toEqual(["Web"]);
});

test("a held book lists all its pages but only its current school is available for study", async () => {
  const user = userEvent.setup();
  const base = abjurer();
  base.context.capabilities.commands.push("wizardVolume");
  base.build.classes[0].level = 11;
  const book = { name: "Fulminating Treatise", rowId: "treatise", quantity: 1, equipped: true, copy: { attuned: true as const }, chargeCapacity: 3,
    rules: { wizardBook: "treatise" as const }, wizardPages: [
      { name: "Magic Missile", spellId: 342, level: 1, magic: { school: "evocation", castingUnit: "action" as const, damage: ["force"] } },
      { name: "Contingency", spellId: 343, level: 6, magic: { school: "abjuration", castingUnit: "minute" as const, damage: [] } },
    ] };
  const sheet = reprojectSheet(base, { inventory: [book] });
  const { recorder } = renderSheet(<SpellsTab layout="compact" />, { sheet });
  await user.click(screen.getByRole("button", { name: "Spellbook" }));
  await user.click(screen.getByRole("button", { name: "Magic books" }));
  await user.click(screen.getByText(/2 available pages/));
  expect(screen.getByText(/Contingency · abjuration/)).toBeVisible();
  await user.click(screen.getByText(/Study for 1 minute/));
  const choice = screen.getByLabelText("Page to study");
  expect(within(choice).queryByText(/Contingency/)).toBeNull();
  await user.selectOptions(screen.getByLabelText("Prepared spell to replace"), ids.shield);
  const page = sheet.calculated.spells.find(spell => spell.name === "Magic Missile")!;
  await user.selectOptions(choice, page.id);
  await user.click(screen.getByRole("button", { name: "Finish study · 1 charge" }));
  expect(recorder.runs[0]).toMatchObject({ kind: "wizardVolume", classId: ids.wizard, rowId: "treatise",
    expected: sheet.revisions, action: { kind: "study", spell: page.id, replace: ids.shield, studied: true } });
  expect(await screen.findByText(/2 of 3 charges/)).toBeVisible();
});

test("choose the target Beast, keep an existing grant, then see a save and end the form in the quick reader", async () => {
  const user = userEvent.setup();
  const base = abjurer();
  const entry = base.build.classes[0];
  entry.level = 10;
  entry.subclass = { name: "Transmuter", applied: [WIZARD_MARK + "transmuter"] };
  base.build.features.push({
    id: "shape" as PcFeatureId, name: "Shape-Shifter", source: { name: "Shape-Shifter", applied: [WIZARD_MARK + "shapeShifter"] },
    classId: ids.wizard, choices: [], category: "subclass", paragraphs: [], poolIds: [ward],
  });
  base.build.pools.find(pool => pool.id === ward)!.resourceKey = "shape-shifter";
  base.build.spellSources[0].spells.push({
    id: "polymorph" as PcSpellId, name: "Polymorph", spellId: 355, level: 4, availability: "alwaysPrepared", withSlot: true,
    magic: { school: "transmutation", castingUnit: "action", damage: [] },
  });
  const beast = { name: "Wolf", cr: 0.25, source: "XMM", hp: 11, ac: 12, size: "Medium", speeds: { walk: 40 } };
  const sheet = reprojectSheet(base, { play: { ...base.play, tempHp: 18 } });
  sheet.wizardBeasts = [{ id: 79, ...beast }];
  const { recorder } = renderSheet(<><SpellsTab layout="compact" /><PlayTab layout="compact" variant="quick" /></>, {
    sheet, run: (command, current) => {
      if (command.kind !== "cast") return applyLocally(current, command);
      const result = applyPcSheetCommand(current, command, {
        wizardBeast: { id: 79, beast: { ...beast, actions: [{ name: "Bite", actionType: "action", description: "Apply {@condition prone|XPHB|Prone}." }], abilityScores: { str: 14, dex: 15, con: 12, int: 3, wis: 12, cha: 6 } } },
      });
      if (!result.ok || !result.change.play) throw new Error(JSON.stringify(result));
      const play = result.change.play;
      const form = play.wizards?.[0].form;
      if (form) form.saves = [13, 10];
      return { kind: "ok", sheet: reprojectSheet(current, { play, revisions: result.revisions }) };
    },
  });
  await user.click(screen.getAllByRole("button", { name: "Cast Polymorph" })[0]);
  await user.click(screen.getByText("Wizard options"));
  await user.selectOptions(screen.getByLabelText(/Beast form/), "79");
  expect(screen.getByRole("button", { name: /^Cast with/ })).toBeDisabled();
  expect(screen.getByRole("radio", { name: /Replace with 11/ })).not.toBeChecked();
  await user.click(screen.getByRole("radio", { name: /Keep 18 existing/ }));
  await user.click(screen.getByRole("button", { name: /^Cast with/ }));
  expect(recorder.runs[0]).toMatchObject({ wizard: { classId: ids.wizard, shape: { beastId: 79, keepTemp: true } } });
  await user.click(await screen.findByRole("button", { name: /Transmuter · Wolf · Save DC 13/ }));
  const dialog = within(screen.getByRole("dialog", { name: /Wizard/ }));
  expect(dialog.queryByRole("button", { name: /Copy spell/ })).toBeNull();
  expect(dialog.getByText(/Spellbook melded/)).toBeVisible();
  await user.click(dialog.getByText("Bite"));
  expect(dialog.getByText("Apply Prone.")).toBeVisible();
  expect(dialog.getByText(/Constitution save · DC 13/)).toBeVisible();
  expect(dialog.getByText(/Next saves · DC 10/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Save succeeded" }));
  expect(await dialog.findByText(/Constitution save · DC 10/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: /Save failed · end form · keep 18/ }));
  expect(recorder.runs[2]).toMatchObject({ kind: "wizard", action: { kind: "endShape" } });
});

test.each([
  ["Web", "XPHB", false], ["Unseen Servant", "XPHB", false], ["Conjure Animals", "XPHB", false],
  ["Summon Beast", "XPHB", true], ["Find Familiar", "XPHB", true], ["Conjure Animals", "PHB", true],
] as const)("the Codex preview and charge button agree for %s (%s)", async (name, source, available) => {
  const user = userEvent.setup();
  const base = abjurer();
  base.context.capabilities.commands.push("wizardVolume");
  const page = base.build.spellSources[0].spells.find(row => row.id === webId)!;
  const level = name === "Find Familiar" || name === "Unseen Servant" ? 1 : name === "Conjure Animals" ? 3 : 2;
  Object.assign(page, { name, source, level, magic: { school: "conjuration", castingUnit: "action", damage: [] } });
  base.play.preparedSpellIds.push(webId);
  const inventory = [{ name: "Planecaller's Codex", rowId: "codex", quantity: 1, equipped: true, copy: { attuned: true as const },
    chargeCapacity: 3, rules: { wizardBook: "codex" as const } }];
  const sheet = reprojectSheet(base, { inventory });
  const { recorder } = renderSheet(<SpellsTab layout="compact" />, { sheet });
  await user.click(screen.getAllByRole("button", { name: "Cast " + name })[0]);
  expect(!!screen.queryByText(/Only if the Conjuration summons/)).toBe(available);
  const dialog = within(screen.getByRole("dialog", { name: "Cast " + name }));
  await user.click(dialog.getByRole("button", { name: new RegExp("^Level " + level + " slot") }));
  expect(recorder.runs[0]).toMatchObject({ kind: "cast", spellId: webId });
  await user.click(screen.getByRole("button", { name: "Spellbook" }));
  await user.click(screen.getByRole("button", { name: "Magic books" }));
  const button = screen.queryByRole("button", { name: "Use power · 1 charge" });
  expect(!!button).toBe(available);
  if (!button) return;
  expect(button.hasAttribute("disabled")).toBe(name !== "Summon Beast");
  if (name !== "Summon Beast") {
    await user.click(screen.getByRole("checkbox", { name: /I summoned a familiar|I chose the option/ }));
  }
  await user.click(button);
  expect(recorder.runs[1]).toMatchObject({ kind: "wizardVolume", action: { kind: "enhance", spell: webId,
    ...(name !== "Summon Beast" && { oneCreature: true }) } });
  expect(await screen.findByText(/2 of 3 charges/)).toBeVisible();
});
