import { act, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcClassId, PcConditionId, PcFeature, PcManualPoolId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { previewVitals } from "../build/VitalsPreview.js";
import { NO_ANSWERS } from "../features/acquireDraft.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { newPc, persistentContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { PlanPicker } from "./PlanPicker.js";
import { ArtificerButton } from "./Workshop.js";

beforeEach(() => {
  installMatchMedia(390);
  installLayoutApis();
});

const id = "inventor" as PcClassId;
const pool = "flash" as PcManualPoolId;
const source = { name: "Flash of Genius", book: "EFA", catalogId: 21 };
const flash: PcFeature = { id: "flash" as PcFeature["id"], source, name: source.name, classId: id, category: "class", poolIds: [pool], choices: [], paragraphs: [] };
function hero(book = "EFA"): PcSheet {
  return reprojectSheet(newPc, {
    context: persistentContext({ commands: ["artificer"] }),
    entity: { ...newPc.entity, abilityScores: { ...newPc.entity.abilityScores, int: 18 } },
    build: {
      ...newPc.build, classes: [{ id, origin: { name: "Artificer", book, catalogId: 20, choices: [] }, hitDie: 8, level: 7 }],
      features: [flash],
      pools: [{ id: pool, source, label: "Flash of Genius", resourceKey: "flash-of-genius", capacity: 4, recovery: [{ on: "long", kind: "all" }],
        scaling: { kind: "fixed", amount: 4, classId: id } }],
    },
  });
}

test("an unchanged Build preview keeps the elixir AC while removing its source previews the real loss", () => {
  const base = hero();
  const name = "Experimental Elixir";
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, effects: ["Resilience"] } },
    build: {
      ...base.build, armor: { manual: null, options: [] },
      classes: [{ ...base.build.classes[0], subclass: { name: "Alchemist", book: "EFA", catalogId: 30, choices: [] } }],
      features: [{ ...flash, name, source: { name, book: "EFA", catalogId: 31 }, category: "subclass", poolIds: undefined }],
    },
  });
  expect(previewVitals(sheet, sheet, NO_ANSWERS).ac.total).toBe(sheet.calculated.ac.total);
  const shell = { ...sheet, build: { ...sheet.build, species: { name: "Tortle", applied: ["effect.armor=formula:tortle"] } } };
  expect(previewVitals(sheet, shell, NO_ANSWERS).offers).toMatchObject([{ total: 18 }]);
  const removed = { ...sheet, build: { ...sheet.build, features: [] } };
  expect(previewVitals(sheet, removed, NO_ANSWERS).ac.total).toBe(sheet.calculated.ac.total - 1);
});

test("Flash shows a preview, costs a use only on confirmation, and follows the saved counter on reopen", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet: hero() });
  const open = () => user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await open();
  await user.type(screen.getByRole("spinbutton", { name: "Failed total" }), "13");
  const reaction = screen.getByRole("button", { name: "Use reaction · total 17" });
  expect(recorder.runs).toHaveLength(0);
  await user.click(reaction);
  expect(recorder.runs).toMatchObject([{ kind: "artificer", action: { type: "flash", roll: 13, target: "You" } }]);
  expect(screen.getByText("You · 13 + 4 = 17.")).toBeVisible();
  await user.keyboard("{Escape}");
  await open();
  expect(screen.getByText("3 / 4 left")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Craft" })).not.toBeInTheDocument();
});

test("the player's focus controls a single bonus roll without charging a second cast", async () => {
  const user = userEvent.setup();
  const { adapter } = createFakeCatalog();
  const base = hero();
  const source = { name: "Alchemical Savant", book: "EFA", catalogId: 28 };
  const sheet = reprojectSheet(base, {
    context: persistentContext({ commands: ["artificer", "cast"] }),
    build: {
      ...base.build, classes: [{ ...base.build.classes[0], spellcasting: "half", subclass: { name: "Alchemist", book: "EFA", catalogId: 24, choices: [] } }],
      features: [{ ...flash, name: source.name, source, category: "subclass", poolIds: undefined }],
      training: { ...base.build.training, tools: ["Alchemist's Supplies", "Tinker's Tools"] },
      spellSources: [{ id: "caster" as PcSpellSourceId, classId: id, origin: { name: "Artificer" },
        spells: [{ id: "bolt" as PcSpellId, level: 0, name: "Fire Bolt", availability: "learned" }], ability: "int" }],
    },
  });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={adapter}>
      <SpellsTab layout="wide" />
    </PcCatalogAdapterContext.Provider>, { sheet },
  );
  await user.click(screen.getByRole("button", { name: "Cast Fire Bolt" }));
  const focus = screen.getByRole("combobox", { name: "Spellcasting focus in hand" });
  expect(focus).toHaveValue("held:alchemist's supplies");
  await user.selectOptions(focus, "held:tinker's tools");
  expect(screen.queryByText(/Alchemical Savant ·/)).not.toBeInTheDocument();
  await user.selectOptions(focus, "held:alchemist's supplies");
  expect(screen.getByText(/Alchemical Savant · \+4 once/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "At will" }));
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Actions" }));
  await user.type(screen.getByRole("spinbutton", { name: "Roll before bonus" }), "12");
  expect(screen.getByRole("button", { name: "Apply bonus" })).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Which roll?" }), "Fire damage");
  await user.click(screen.getByRole("button", { name: "Apply bonus" }));
  expect(recorder.runs).toMatchObject([
    { kind: "cast", artificer: { focus: "held:alchemist's supplies" } },
    { kind: "artificer", action: { type: "bonus", roll: 12, benefit: "Alchemical Savant", effect: "Fire damage" } },
  ]);
  expect(screen.getByText("Alchemical Savant · 12 +4 = 16. Fire damage.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply bonus" })).not.toBeInTheDocument();
});

test("Flash cannot use the workshop shortcut during a lasting condition", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, { play: {
    ...base.play, conditions: [{ name: "Paralyzed", id: "held" as PcConditionId }],
  } });
  const { recorder } = renderSheet(<ArtificerButton />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.type(screen.getByRole("spinbutton", { name: "Failed total" }), "13");
  expect(screen.getByRole("button", { name: "Use reaction · total 17" })).toBeDisabled();
  expect(screen.getByText("Paralyzed prevents reactions.")).toBeVisible();
  expect(recorder.runs).toEqual([]);
});

test("Flash on a board shows the total and reviews an already used reaction before paying on that board alone", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(hero(), { context: persistentContext({ commands: ["spendPool", "artificer"] }) });
  const sent: unknown[] = [];
  const reactions = { name: "Blake", spent: true, seen: { start: 3, count: 1 }, locked: false, use: async (name: string, request: unknown) => {
    sent.push([name, request]);
    return { kind: "ok" as const, sheet };
  } };
  const { recorder } = renderSheet(adapter => <PcSheetAdapterContext.Provider value={{ ...adapter, reactions }}>
    <ArtificerButton quick />
  </PcSheetAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.type(screen.getByRole("spinbutton", { name: "Failed total" }), "13");
  expect(screen.getByText("You · 13 + 4 = 17")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Use Flash of Genius/ }));
  expect(sent).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Use anyway" }));
  expect(recorder.runs).toEqual([]);
  expect(sent).toEqual([[flash.name, { key: flash.id, payment: { kind: "pool", poolId: pool }, override: true,
    expected: { build: sheet.revisions.build, play: sheet.revisions.play, reaction: { start: 3, count: 1 } } }]]);
});

test.each([["another spend", { start: 3, count: 2 }], ["a turn of their own that passed", { start: 4, count: 1 }]])(
  "an open exception is reviewed again after %s, though the reaction reads as spent both times", async (_, later) => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(hero(), { context: persistentContext({ commands: ["spendPool", "artificer"] }) });
    const use = vi.fn(async (_name: string, _request: unknown) => ({ kind: "ok" as const, sheet }));
    let change!: () => void;
    function Board({ children }: { children: (seen: { start: number; count: number }) => ReactNode }) {
      const [seen, setSeen] = useState({ start: 3, count: 1 });
      change = () => setSeen(later);
      return children(seen);
    }
    renderSheet(adapter => <Board>{seen => (
      <PcSheetAdapterContext.Provider value={{ ...adapter, reactions: { name: "Blake", spent: true, seen, locked: false, use } }}>
        <ArtificerButton quick />
      </PcSheetAdapterContext.Provider>)}</Board>, { sheet });
    await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
    await user.type(screen.getByRole("spinbutton", { name: "Failed total" }), "13");
    await user.click(screen.getByRole("button", { name: /^Use Flash of Genius/ }));
    expect(screen.getByRole("button", { name: "Use anyway" })).toBeVisible();
    act(() => change());
    expect(screen.queryByRole("button", { name: "Use anyway" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review the use" }));
    expect(use).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Use anyway" }));
    expect(use.mock.calls[0][1]).toMatchObject({ override: true, expected: { reaction: later } });
  });

test("a named spell reaction sends the selected focus and its inventory revision through the board alone", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    context: persistentContext({ commands: ["cast", "artificer"] }),
    build: { ...base.build, classes: [{ ...base.build.classes[0], spellcasting: "half" }],
      spellSources: [{ id: "caster" as PcSpellSourceId, classId: id, origin: { name: "Artificer" }, ability: "int",
        spells: [{ id: "elements" as PcSpellId, level: 1, name: "Absorb Elements", source: "XGE", availability: "alwaysPrepared",
          details: { castingTime: "1 reaction", range: "Self", components: "S", duration: "1 round", paragraphs: [] } }] }] },
  });
  const sent: unknown[] = [];
  const reactions = { name: "Crafter", spent: false, seen: { start: 3, count: 0 }, locked: false, use: async (name: string, request: unknown) => {
    sent.push([name, request]);
    return { kind: "ok" as const, sheet };
  } };
  const { recorder } = renderSheet(adapter => <PcSheetAdapterContext.Provider value={{ ...adapter, reactions }}>
    <SpellsTab layout="wide" />
  </PcSheetAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: "Cast Absorb Elements" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Spellcasting focus in hand" }), "held:thieves' tools");
  await user.click(screen.getByRole("button", { name: /^Level 1 slot/ }));
  expect(recorder.runs).toEqual([]);
  expect(sent).toEqual([["Absorb Elements", {
    key: "spell:caster:elements", payment: { kind: "slot", poolId: "slot:1" }, override: false,
    artificer: { focus: "held:thieves' tools" }, expected: { ...sheet.revisions, reaction: { start: 3, count: 0 } },
  }]]);
});

test.each([true, false])("a Wizard chooses a potion and sees how to access the batch (quick panel %s)", async quick => {
  const user = userEvent.setup();
  const name = "Tasha's Bubbling Cauldron";
  const { adapter } = createFakeCatalog({ spells: [spellSummary(421, name, 6, ["Wizard"], { origin: "imported" })] });
  adapter.useCauldronPotions = () => ({ status: "ready", retry: () => {}, data: [
    { id: 27, name: "Potion of Growth", source: "XDMG", rarity: "uncommon", category: "potion" },
    { id: 28, name: "Potion of Flying", source: "XDMG", rarity: "very rare", category: "potion" },
  ] });
  const sourceId = "wizard" as PcSpellSourceId;
  const sheet = reprojectSheet(newPc, {
    context: persistentContext({ commands: quick ? ["cast"] : ["cast", "cauldron"] }),
    entity: { ...newPc.entity, abilityScores: { ...newPc.entity.abilityScores, int: 18 } },
    play: { ...newPc.play, cauldron: { remaining: 0, potionId: 27, allies: ["Scout"] } },
    build: {
      ...newPc.build, classes: [{ id, origin: { name: "Wizard", choices: [] }, hitDie: 6, spellcasting: "full", level: 11 }],
      spellSources: [{ id: sourceId, classId: id, origin: { name: "Wizard" }, ability: "int",
        spells: [{ id: "brew" as PcSpellId, spellId: 421, name, source: "XPHB", level: 6, availability: "alwaysPrepared" }] }],
    },
  });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>, { sheet },
  );
  const buttons = screen.queryAllByRole("button", { name: "Bubbling Cauldron" });
  expect(buttons).toHaveLength(quick ? 0 : 1);
  if (!quick) await user.click(buttons[0]);
  expect(screen.queryAllByText("With Scout")).toHaveLength(quick ? 0 : 1);
  expect(screen.queryByRole("button", { name: "Take into Gear" })).not.toBeInTheDocument();
  if (!quick) await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: `Cast ${name}` }));
  const slot = screen.getByRole("button", { name: /^Level 6 slot/ });
  await user.click(slot);
  expect(recorder.runs).toHaveLength(0);
  expect(screen.getByText(/Casting again removes the last vial/)).toBeVisible();
  expect(screen.getByText(quick ? /open Bubbling Cauldron on your full sheet/ : /open Bubbling Cauldron\.$/)).toBeVisible();
  const kind = screen.getByRole("combobox", { name: "Potion to duplicate" });
  expect(within(kind).queryByRole("option", { name: /Flying/ })).not.toBeInTheDocument();
  await user.selectOptions(kind, "27");
  await user.click(slot);
  expect(recorder.runs).toMatchObject([{ kind: "cast", sourceId, spellId: "brew", payment: { kind: "slot", poolId: "slot:6" },
    potionId: 27, expected: sheet.revisions }]);
});

test("old Infuse Item characters do not get the EFA workshop", () => {
  renderSheet(<ArtificerButton />, { sheet: hero("TCE") });
  expect(screen.queryByRole("button", { name: "Artificer workshop" })).not.toBeInTheDocument();
});

test("the Armorer’s open plan offers visible armor families once and sends the plan name, never a base or a sibling", async () => {
  const user = userEvent.setup();
  const { adapter } = createFakeCatalog();
  const common = { plans: ["common-item"], rarity: "common", source: "XDMG" } as const;
  adapter.useArtificer = () => ({ status: "ready", retry: () => {}, data: { spells: [], items: [
    { ...common, id: 10, name: "Cast-Off Leather Armor", family: "Cast-Off Armor", category: "light armor", plans: [...common.plans] },
    { ...common, id: 11, name: "Cast-Off Chain Mail", family: "Cast-Off Armor", category: "heavy armor", plans: [...common.plans] },
    { ...common, id: 12, name: "Clockwork Amulet", category: "wondrous item", plans: [...common.plans] },
  ] } });
  const selected: string[] = [];
  renderSheet(
    <PcCatalogAdapterContext.Provider value={adapter}>
      <PlanPicker question="item-plan-armor-common-item" value="" change={text => selected.push(text)} />
    </PcCatalogAdapterContext.Provider>, { sheet: hero() },
  );
  const picker = screen.getByRole("combobox", { name: "Armor plan" });
  expect(within(picker).getAllByRole("option")).toHaveLength(2);
  await user.selectOptions(picker, "Cast-Off Armor");
  expect(selected).toEqual(["Cast-Off Armor"]);
});

test("tool checks add Expertise once, give Advantage on matching training and can use Flash on failure", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, { build: {
    ...base.build, skills: { arcana: { rank: "expertise" } }, toolExpertise: ["Alchemist's Supplies"],
    training: { ...base.build.training, tools: ["Alchemist's Supplies"] },
  } });
  const { recorder } = renderSheet(<ArtificerButton />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Tools" }));
  await user.selectOptions(screen.getByLabelText("Also using a proficient skill"), "arcana");
  await user.type(screen.getByLabelText("d20"), "2");
  await user.type(screen.getByLabelText("Second d20"), "4");
  expect(screen.getByText("14 vs DC 15 · Failure")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Flash of Genius · Reaction for 18" }));
  expect(recorder.runs).toMatchObject([{ kind: "artificer", action: { type: "flash", roll: 14, target: "Alchemist's Supplies" } }]);
});

test("the rest preview separates expiring items and borrowed spells from the dawn use", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    context: persistentContext({ commands: ["artificer", "rest"] }),
    play: { ...base.play, artificer: { classId: id, toolUses: [{
      rowId: "tool", itemId: 91, grant: { hours: 6, spell: { id: "gift" as PcSpellId, name: "True Strike", level: 0, availability: "learned" } },
    }] } },
    inventory: [
      { rowId: "torch", name: "Torch", quantity: 1, copy: { artificer: { kind: "tinker" } } },
      { rowId: "tool", name: "+1 All-Purpose Tool", quantity: 1, copy: { attuned: true }, itemId: 91 },
    ],
  });
  renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(screen.getByRole("button", { name: "Long rest" }));
  const changes = screen.getByRole("region", { name: "Changes" });
  expect(changes).toHaveTextContent("Items vanish Torch");
  expect(changes).toHaveTextContent("Borrowed cantrip ends True Strike");
  expect(changes).toHaveTextContent("+1 All-Purpose Tool");
  await user.click(screen.getByLabelText("The rest lasts past dawn"));
  expect(changes).not.toHaveTextContent("+1 All-Purpose Tool");
  expect(changes).toHaveTextContent("Borrowed cantrip ends True Strike");
});

test("two Protectors require an explicit burst and independent choices for the owner and both cannons", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    play: { ...base.play, tempHp: 12, artificer: { classId: id, companions: [
      { kind: "homunculus", hp: 12 },
      { kind: "cannon", size: "Tiny", hp: 75, tempHp: 13, mode: "Protector" },
      { kind: "cannon", size: "Small", hp: 70, tempHp: 7, mode: "Protector" },
    ] } },
    build: {
      ...base.build, classes: [{ ...base.build.classes[0], level: 15, subclass: { name: "Artillerist", book: "EFA", catalogId: 30, choices: [] } }],
      features: ["Eldritch Cannon", "Fortified Position"].map((name, index) => ({
        ...flash, id: `cannon-${index}` as PcFeature["id"], name, source: { name, book: "EFA", catalogId: 31 + index },
        category: "subclass", poolIds: undefined,
      })),
    },
  });
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Artillerist" }));
  const rolls = screen.getAllByRole("spinbutton", { name: "Protector · roll 2d8" });
  const activate = screen.getByRole("button", { name: "Activate both" });
  await user.type(rolls[0], "8");
  await user.type(rolls[1], "16");
  await user.click(screen.getByRole("checkbox", { name: /Include me/ }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Temporary HP · Cannon 1" }), "replace");
  await user.selectOptions(screen.getByRole("combobox", { name: "Temporary HP · Cannon 2" }), "keep");
  expect(activate).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "My Protector" }), "1");
  expect(activate).toBeDisabled();
  const ownHp = screen.getByRole("combobox", { name: "Temporary HP · You" });
  await user.selectOptions(ownHp, "Replace with new 12");
  await user.selectOptions(screen.getByRole("combobox", { name: "My Protector" }), "2");
  expect(activate).toBeDisabled();
  await user.selectOptions(ownHp, "Keep existing 12");
  await user.selectOptions(screen.getByRole("combobox", { name: "My Protector" }), "1");
  expect(activate).toBeDisabled();
  await user.selectOptions(ownHp, "Replace with new 12");
  await user.click(activate);
  expect(recorder.runs).toMatchObject([{ kind: "artificer", action: { type: "activate",
    protector: [{ roll: 8, tempHp: "replace" }, { roll: 16, tempHp: "keep" }], self: { cannon: 1, tempHp: "replace" } } }]);
  expect(screen.getByText(/75\/75 HP \+ 12 temp/)).toBeVisible();
  expect(screen.getByText(/70\/75 HP \+ 7 temp/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Activate both" })).toBeDisabled();

  // The Homunculus precedes both cannons in the saved list. Target the second cannon by the same number as its activation.
  const first = within(screen.getByRole("region", { name: "Eldritch Cannon 1" }));
  const second = within(screen.getByRole("region", { name: "Eldritch Cannon 2" }));
  await user.type(second.getByRole("spinbutton", { name: "HP change or dice rolled" }), "5");
  await user.click(second.getByRole("button", { name: "Damage" }));
  expect(recorder.runs.at(-1)).toMatchObject({ action: { type: "companion", index: 2, operation: "damage", amount: 5 } });
  expect(first.getByText(/75\/75 HP \+ 12 temp/)).toBeVisible();
  expect(second.getByText(/70\/75 HP \+ 2 temp/)).toBeVisible();
});

test("the last Armorer creation offers only plans with an eligible armor or shield printing", async () => {
  const user = userEvent.setup();
  const { adapter } = createFakeCatalog();
  adapter.useArtificer = () => ({ status: "ready", retry: () => {}, data: { spells: [], items: [
    { id: 23, name: "Bag of Holding", source: "XDMG", rarity: "uncommon", category: "wondrous item", plans: ["bag-of-holding"] },
    { id: 24, name: "Sentinel Shield", source: "XDMG", rarity: "uncommon", category: "shield", plans: ["sentinel-shield"] },
  ] } });
  const base = hero();
  const made = ["manifold tool", "wand of magic detection", "clockwork amulet"].map(plan => ({ plan, armor: false }));
  const features = [["Replicate Magic Item", "1", "bag-of-holding"], ["Improved Armorer", "armor", "sentinel-shield"]]
    .map(([name, slot, key], index) => ({
      ...flash, id: `plan-${slot}` as PcFeature["id"], name, source: { name, book: "EFA", catalogId: 31 + index }, poolIds: undefined,
      choices: [{ key: `branch.item-plan-${slot}`, selections: [{ key, label: key }] }],
    }));
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, rest: "long", made } },
    build: { ...base.build, features, classes: [
      { ...base.build.classes[0], level: 9, subclass: { name: "Armorer", book: "EFA", catalogId: 30, choices: [] } },
    ] },
  });
  renderSheet(<PcCatalogAdapterContext.Provider value={adapter}><ArtificerButton /></PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Plans" }));
  const plan = screen.getByRole("combobox", { name: "Plan to make" });
  expect(within(plan).queryByRole("option", { name: "Bag of Holding" })).not.toBeInTheDocument();
  expect(screen.getByText("This item must be armor or a shield.")).toBeVisible();
  await user.selectOptions(plan, "Sentinel Shield");
  expect(screen.getByRole("button", { name: "Make with Tinker’s Tools" })).toBeEnabled();
});

test("Gaunt resolves at turn start and Moist on a hit using the current companion, not a claimed DC or damage", async () => {
  const user = userEvent.setup();
  const base = hero();
  const name = "Reanimated Companion";
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, companions: [
      { kind: "companion", hp: 49, modifications: ["Gaunt", "Moist"] },
    ] } },
    build: {
      ...base.build, classes: [{ ...base.build.classes[0], level: 9, subclass: { name: "Reanimator", book: "RHW", catalogId: 30, choices: [] } }],
      features: [{ ...flash, name, source: { name, book: "RHW", catalogId: 31 }, category: "subclass", poolIds: undefined }],
    },
  });
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Reanimator" }));
  await user.click(screen.getByText("Within 10 ft. · Gaunt and Moist"));
  const start = screen.getByRole("button", { name: "Resolve Gaunt at turn start" });
  const attack = screen.getByRole("button", { name: "Resolve Moist on hit" });
  expect(attack).toBeDisabled();
  await user.type(screen.getByRole("textbox", { name: "Nearby creature" }), "Ogre");
  expect(start).toBeDisabled();
  await user.type(screen.getByRole("spinbutton", { name: "Wisdom save · DC 16" }), "15");
  await user.click(start);
  expect(screen.getByText(/Ogre · Wisdom 15 vs DC 16 · Frightened/)).toBeVisible();
  await user.click(attack);
  expect(screen.getByText(/Ogre takes 4 Acid damage/)).toBeVisible();
  expect(recorder.runs.map(row => row.kind === "artificer" && row.action)).toEqual([
    { type: "gaunt", startsWithin10: true, target: "Ogre", save: 15 },
    { type: "moist", hitWithin10: true, target: "Ogre" },
  ]);
});

test("changing attack ability then growing leaves one weapon with the new reach and smaller targets", async () => {
  const user = userEvent.setup();
  const base = hero();
  const suit = { rowId: "suit", name: "Plate", rules: { category: "heavy armor", effects: [] }, equipped: true, quantity: 1 };
  const model = { name: "Dreadnaught", book: "EFA", catalogId: 32, applied: ["effect.unarmed=forceDemolisher"] };
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, armor: suit.rowId } },
    inventory: [suit],
    build: {
      ...base.build,
      classes: [{ ...base.build.classes[0], subclass: { name: "Armorer", book: "EFA", catalogId: 30, choices: [] } }],
      features: [
        { ...flash, id: "armor" as PcFeature["id"], name: "Arcane Armor", category: "subclass",
          source: { name: "Arcane Armor", book: "EFA", catalogId: 31 }, poolIds: undefined },
        { ...flash, name: model.name, source: model, category: "subclass" },
      ],
      pools: [{ ...base.build.pools[0], source: model, label: "Giant Stature", resourceKey: "giant-stature" }],
    },
  });
  const grown = reprojectSheet(sheet, { play: { ...sheet.play, artificer: { ...sheet.play.artificer!, stature: "Large" } } });
  expect(previewVitals(grown, grown, NO_ANSWERS).size).toBe("large");
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Armorer" }));
  await user.click(screen.getByText("Attack and damage ability"));
  await user.selectOptions(screen.getByRole("combobox", { name: "Use for both rolls" }), "usual");
  await user.click(screen.getByRole("button", { name: "Apply ability" }));
  await user.click(screen.getByRole("button", { name: "Use Giant Stature" }));
  expect(screen.getByText("STR · 15 ft.")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Creature hit" }), "Bandit");
  await user.selectOptions(screen.getByRole("combobox", { name: "Smaller creature" }), "medium");
  await user.click(screen.getByRole("button", { name: "Push on hit" }));
  expect(recorder.runs.at(-1)).toMatchObject({ kind: "artificer", action: { type: "demolish", target: "Bandit", size: "medium" } });
});

test("a shorter final crafting session defaults to the time left", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, project: {
      name: "Chain Shirt", itemId: 34, tool: "Smith's Tools", hours: 20, worked: 16, costCp: 2500, assistants: 0,
    } } },
  });
  renderSheet(<ArtificerButton />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Craft" }));
  expect(screen.getByRole("spinbutton", { name: "Hours worked" })).toHaveValue(4);
  expect(screen.getByRole("button", { name: "Finish project" })).toBeEnabled();
});

test("a Battle Smith can repair the servant and channel Arcane Jolt into an injured defender", async () => {
  const user = userEvent.setup();
  const base = hero();
  const jolt = { name: "Arcane Jolt", book: "EFA", catalogId: 32 };
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, companions: [
      { kind: "homunculus", spellLevel: 2, hp: 3 }, { kind: "defender", hp: 40 },
    ] } },
    build: {
      ...base.build,
      classes: [{ ...base.build.classes[0], level: 9, subclass: { name: "Battle Smith", book: "EFA", catalogId: 30, choices: [] } }],
      features: [
        { ...flash, id: "steel" as PcFeature["id"], name: "Steel Defender", category: "subclass",
          source: { name: "Steel Defender", book: "EFA", catalogId: 31 }, poolIds: undefined },
        { ...flash, name: jolt.name, source: jolt, category: "subclass" },
      ],
      pools: [{ ...base.build.pools[0], source: jolt, label: "Arcane Jolt", resourceKey: "arcane-jolt" }],
    },
  });
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Battle Smith" }));
  await user.type(screen.getByRole("spinbutton", { name: "HP change or dice rolled" }), "6");
  await user.click(screen.getByRole("button", { name: "Repair servant within 5 ft." }));
  expect(screen.getByText(/Homunculus Servant · 13\/15 HP/)).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: /Restore HP to a creature/ }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Healing recipient" }), "defender");
  await user.type(screen.getByRole("spinbutton", { name: "Roll 2d6" }), "9");
  await user.click(screen.getByRole("button", { name: "Restore HP" }));
  expect(recorder.runs).toMatchObject([
    { action: { type: "companion", index: 1, operation: "repairServant", amount: 6 } },
    { action: { type: "jolt", mode: "healing", target: { ally: "defender" }, amount: 9 } },
  ]);
  expect(screen.getByText(/AC 16 · 49\/50 HP/)).toBeVisible();
});
