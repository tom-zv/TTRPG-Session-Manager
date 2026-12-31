import { act, cleanup, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcClassId, PcFeature, PcManualPoolId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { boundNeris, newPc, persistentContext, reprojectSheet } from "../testSupport/fixtures.js";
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

test("a cast sends the focus the player picks, starting from the Alchemist's own supplies", async () => {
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
  await user.selectOptions(focus, "held:alchemist's supplies");
  await user.click(screen.getByRole("button", { name: "At will" }));
  expect(recorder.runs).toMatchObject([{ kind: "cast", artificer: { focus: "held:alchemist's supplies" } }]);
});

/** Knows Absorb Elements, a spell cast with a reaction. */
function absorber() {
  const base = hero();
  return reprojectSheet(base, {
    context: persistentContext({ commands: ["cast", "artificer"] }),
    build: { ...base.build, classes: [{ ...base.build.classes[0], spellcasting: "half" }],
      spellSources: [{ id: "caster" as PcSpellSourceId, classId: id, origin: { name: "Artificer" }, ability: "int",
        spells: [{ id: "elements" as PcSpellId, level: 1, name: "Absorb Elements", source: "XGE", availability: "alwaysPrepared",
          details: { castingTime: "1 reaction", range: "Self", components: "S", duration: "1 round", paragraphs: [] } }] }] },
  });
}

test.each([["another spend", { start: 3, count: 2 }], ["a turn of their own that passed", { start: 4, count: 1 }]])(
  "an open exception is reviewed again after %s, though the reaction reads as spent both times", async (_, later) => {
    const user = userEvent.setup();
    const sheet = absorber();
    const use = vi.fn(async (_name: string, _request: unknown) => ({ kind: "ok" as const, sheet }));
    let change!: () => void;
    function Board({ children }: { children: (seen: { start: number; count: number }) => ReactNode }) {
      const [seen, setSeen] = useState({ start: 3, count: 1 });
      change = () => setSeen(later);
      return children(seen);
    }
    renderSheet(adapter => <Board>{seen => (
      <PcSheetAdapterContext.Provider value={{ ...adapter, reactions: { name: "Crafter", spent: true, used: () => undefined, seen, locked: false, use } }}>
        <SpellsTab layout="wide" />
      </PcSheetAdapterContext.Provider>)}</Board>, { sheet });
    await user.click(screen.getByRole("button", { name: "Cast Absorb Elements" }));
    await user.click(screen.getByRole("button", { name: /^Level 1 slot/ }));
    expect(screen.getByRole("button", { name: "Cast anyway" })).toBeVisible();
    act(() => change());
    expect(screen.queryByRole("button", { name: "Cast anyway" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review the use" }));
    expect(use).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Level 1 slot/ }));
    await user.click(screen.getByRole("button", { name: "Cast anyway" }));
    expect(use.mock.calls[0][1]).toMatchObject({ override: true, expected: { reaction: later } });
  });

test("a named spell reaction sends the selected focus and its inventory revision through the board alone", async () => {
  const user = userEvent.setup();
  const sheet = absorber();
  const sent: unknown[] = [];
  const reactions = { name: "Crafter", spent: false, used: () => undefined, seen: { start: 3, count: 0 }, locked: false, use: async (name: string, request: unknown) => {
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

test("in a fight an elixir is drunk through the form of the board, and outside it on the sheet", async () => {
  const user = userEvent.setup(), base = hero(), source = { name: "Experimental Elixir", book: "EFA", catalogId: 28 };
  const vial = { rowId: "vial", name: "Elixir of Healing", quantity: 1, copy: { artificer: { kind: "elixir", effect: "Healing" } } } as const;
  const sheet = (context: PcSheet["context"]) => reprojectSheet(base, { context, inventory: [vial], build: { ...base.build,
    classes: [{ ...base.build.classes[0], subclass: { name: "Alchemist", book: "EFA", catalogId: 24, choices: [] } }], features: [flash, { ...flash, id: "elixir" as PcFeature["id"], name: source.name, source, category: "subclass", poolIds: undefined }] } });
  const open = async () => { await user.click(screen.getByRole("button", { name: "Artificer workshop" })); await user.click(screen.getByRole("button", { name: "Alchemist" })); };
  const started = vi.fn();
  const inFight = renderSheet(adapter => <PcSheetAdapterContext value={{ ...adapter, useInEncounter: started }}><ArtificerButton /></PcSheetAdapterContext>,
    { sheet: sheet({ ...boundNeris.context, capabilities: { ...boundNeris.context.capabilities, commands: ["artificer"] } }) });
  await open();
  await user.click(screen.getByRole("button", { name: "Drink" }));
  expect(started).toHaveBeenCalledExactlyOnceWith({ kind: "item", rowId: "vial", use: "drink" });
  expect(inFight.recorder.runs).toEqual([]);
  cleanup();
  renderSheet(<ArtificerButton />, { sheet: sheet(persistentContext({ commands: ["artificer"] })) });
  await open();
  expect(screen.getByRole("button", { name: "Drink" })).toBeDisabled();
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

test("tool checks add Expertise once and give Advantage on matching training", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, { build: {
    ...base.build, skills: { arcana: { rank: "expertise" } }, toolExpertise: ["Alchemist's Supplies"],
    training: { ...base.build.training, tools: ["Alchemist's Supplies"] },
  } });
  renderSheet(<ArtificerButton />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Tools" }));
  await user.selectOptions(screen.getByLabelText("Also using a proficient skill"), "arcana");
  await user.type(screen.getByLabelText("d20"), "2");
  await user.type(screen.getByLabelText("Second d20"), "4");
  expect(screen.getByText("14 vs DC 15 · Failure")).toBeVisible();
});

test("the rest preview separates expiring items and borrowed spells from the dawn use", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    context: persistentContext({ commands: ["artificer", "rest"] }),
    play: { ...base.play, artificer: { classId: id, toolUses: [{
      rowId: "tool", itemId: 91, cantrip: { id: "gift" as PcSpellId, name: "True Strike", level: 0, availability: "learned" },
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

test("damage goes to the cannon it was typed for, after a companion saved before both", async () => {
  const user = userEvent.setup();
  const base = hero();
  const sheet = reprojectSheet(base, {
    play: { ...base.play, artificer: { classId: id, companions: [
      { kind: "homunculus", hp: 12 },
      { kind: "cannon", size: "Tiny", hp: 75 },
      { kind: "cannon", size: "Small", hp: 70 },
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
  const first = within(screen.getByRole("region", { name: "Eldritch Cannon 1" }));
  const second = within(screen.getByRole("region", { name: "Eldritch Cannon 2" }));
  await user.type(second.getByRole("spinbutton", { name: "HP change or dice rolled" }), "5");
  await user.click(second.getByRole("button", { name: "Damage" }));
  expect(recorder.runs.at(-1)).toMatchObject({ action: { type: "companion", index: 2, operation: "damage", amount: 5 } });
  expect(first.getByText(/75\/75 HP/)).toBeVisible();
  expect(second.getByText(/65\/75 HP/)).toBeVisible();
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

test("an armor weapon follows the attack ability chosen for it", async () => {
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
  renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Armorer" }));
  await user.click(screen.getByText("Attack and damage ability"));
  await user.selectOptions(screen.getByRole("combobox", { name: "Use for both rolls" }), "usual");
  await user.click(screen.getByRole("button", { name: "Apply ability" }));
  expect(screen.getByText("STR · 10 ft.")).toBeVisible();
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

test("a Battle Smith can repair the servant", async () => {
  const user = userEvent.setup();
  const base = hero();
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
      ],
    },
  });
  const { recorder } = renderSheet(<ArtificerButton quick />, { sheet });
  await user.click(screen.getByRole("button", { name: "Artificer workshop" }));
  await user.click(screen.getByRole("button", { name: "Battle Smith" }));
  await user.type(screen.getByRole("spinbutton", { name: "HP change or dice rolled" }), "6");
  await user.click(screen.getByRole("button", { name: "Repair servant within 5 ft." }));
  await user.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByText(/13\/15 HP/)).toBeVisible();
  expect(recorder.runs).toMatchObject([
    { action: { type: "companion", index: 1, operation: "repairServant", amount: 6 } },
  ]);
});
