import { expect, test } from "vitest";
import type { Elixir } from "../../../../DTO/pcSheets/artificer.js";
import type { PcBuild, PcClass, PcFeature, PcInventoryRow, PcSheet } from "../../../../DTO/pcSheets/types.js";
import { validateItemUses, type ItemUse } from "../../../dnd5e/itemUse.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "../pcSheet.js";
import { pcMasteryMark } from "../pcMastery.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { bindUse } from "./bind.js";
import { carriedUses, itemCastOf, itemPrice } from "./itemUses.js";
import type { UseSource } from "./types.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 15,
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 12, cha: 8 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const klass = (name: string, level: number): PcClass => ({ id: name as PcClass["id"], origin: { name }, level, hitDie: 8 });
const holds = (items: PcInventoryRow[], classes = [klass("Wizard", 5)], features: PcFeature[] = []) => {
  const build: PcBuild = { ...initialPcBuild(entity), classes, features };
  return { build, calculated: calculatePcSheet(entity, build, initialPcPlayState(), items), inventory: { items, revision: 1 }, entity, play: initialPcPlayState(),
    vitals: { currentHp: 20, fullHp: 20, tempHp: 0, conditions: [] }, revisions: { build: 1, play: 1, inventory: 1 },
    context: { authority: { kind: "persistent" }, capabilities: { commands: ["consumeItem", "spendCharge", "setCharges", "castItem"] } } } as unknown as PcSheet;
};
/** Opens a use from something carried, as the server does. */
const bindFrom = (sheet: PcSheet, source: UseSource, marked = false) =>
  bindUse(sheet, { runId: "", actor: { instanceId: 1, templateId: 7 }, source, payment: { kind: "item", ...(marked && { marked: true }) }, rows: [], totals: [], added: [], effect: null }, {});
const record = { id: 3, revision: 2 };
const row = (name: string, uses: ItemUse[], more: Partial<PcInventoryRow> = {}): PcInventoryRow => ({ rowId: name, name, quantity: 1, itemId: 3, ...more, rules: { uses, record, ...more.rules } });
const flash: ItemUse = { key: "flash", name: "Flash", cost: { charges: 2 }, dc: 15,
  steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" }, conditions: [{ name: "blinded" }] } };

test("what is carried offers its uses, and one that asks for attunement only while attuned", () => {
  const bound = { rules: { requiresAttunement: true as const } };
  const { inventory, ...sheet } = holds([row("Lamp", [flash]), row("Sun", [flash], bound), row("Star", [flash], { ...bound, copy: { attuned: true } })]);
  expect(carriedUses({ ...sheet, inventory }).map(({ row: { name }, use, item }) => [name, use.dc, item])).toEqual([["Lamp", 15, record], ["Star", 15, record]]);
});

test("the table reads the item, and which of its uses where it has several", () => {
  expect(carriedUses(holds([row("Lamp", [flash]), row("Jug", [flash, { key: "pour", name: "Pour", steps: [] }])])).map(({ title }) => title)).toEqual(["Lamp", "Flash (Jug)", "Pour (Jug)"]);
});

test("a number that is the user's own is worked out from their ability and proficiency", () => {
  const [{ use }] = carriedUses(holds([row("Net", [{ ...flash, dc: "dex", attack: "dex" }])]));
  expect([use.dc, use.attack]).toEqual([13, 5]);
});

test("a price reads as what is left, and one that was used before says so", () => {
  const items = [row("Lamp", [flash], { chargeCapacity: 6, copy: { charges: { current: 3, max: 6 } } }), row("Draught", [{ key: "drink", name: "Drink", cost: { one: true }, steps: [] }], { quantity: 4 }), row("Bell", [{ key: "ring", name: "Ring", steps: [] }])];
  const sheet = holds(items);
  const price = (rowId: string, use: string) => itemPrice(sheet, { kind: "item", rowId: rowId as never, use });
  expect([price("Lamp", "flash"), price("Draught", "drink"), price("Bell", "ring")]).toEqual([
    { text: "2 charges · 3 of 6 left", spent: true }, { text: "One Draught · 4 left", spent: true }, undefined]);
});

test("a linked item that was never used pays from the charges its row shows, and an empty one refuses", () => {
  const bind = (current?: number, quantity = 1) => {
    const lamp = row("Lamp", [flash], { quantity, chargeCapacity: 6, ...(current !== undefined && { copy: { charges: { current, max: 6 } } }) });
    return bindFrom(holds([lamp]), { kind: "item", rowId: lamp.rowId, use: "flash", item: record });
  };
  expect(bind()).toMatchObject({ ok: true, use: { name: "Lamp", dc: 15, command: { kind: "spendCharge", amount: 2 } } });
  // One of several parts from the others with its first charge.
  expect(bind(undefined, 2)).toMatchObject({ ok: true });
  expect(bind(1)).toEqual({ ok: false, message: "The copy has too few charges remaining." });
});

test("a form opened on one item is refused once the row is linked to another, with the same use, family or spell", () => {
  const changed = { ok: false, message: "This item changed in the Compendium. Open it again." };
  const family = { id: 8, revision: 1 }, blade = (id: number, of = family) => holds([row("Blade", [flash], { chargeCapacity: 6, rules: { record: { id, revision: 2, family: of } } })]);
  const source = { kind: "item", rowId: "Blade" as never, use: "flash", item: { id: 3, revision: 2, family } } as const;
  expect(bindFrom(blade(3), source)).toMatchObject({ ok: true, use: { owner: { kind: "item", ...family } } });
  expect([bindFrom(blade(4), source), bindFrom(blade(3, { id: 8, revision: 2 }), source)]).toEqual([changed, changed]);

  const wand = (id: number) => holds([row("Wand", [], { chargeCapacity: 6, equipped: true, rules: { record: { id, revision: 2 }, effects: [{ kind: "spell", name: "Burst", level: 1, cost: { kind: "charges", amount: 1 } }] } })]);
  const { itemSpells: [held] } = wand(3).calculated, cast = { ...itemCastOf(held, held.spells[0])!, spell: null, item: { id: 3, revision: 2 } };
  expect(bindFrom(wand(3), cast)).toMatchObject({ ok: true, use: { name: "Burst" } });
  expect(bindFrom(wand(4), cast)).toEqual(changed);
});

test("an item whose charges are rolled waits for that number, can be marked before it, and then counts down from it", () => {
  const blade = holds([row("Blade", [flash], { chargeRoll: "1d8 + 1" })]), source = { kind: "item", rowId: "Blade" as never, use: "flash", item: record } as const;
  expect(itemPrice(blade, source)?.text).toBe("Its charges are still to be set in Gear · 1d8 + 1");
  expect(bindFrom(blade, source)).toEqual({ ok: false, message: "Set the charges that were rolled for this item first." });
  expect(bindFrom(blade, source, true)).toMatchObject({ ok: true, use: { command: null } });
  const set = (sheet: PcSheet, current: number, rolled?: true) => {
    const result = applyPcSheetCommand(sheet, { kind: "setCharges", rowId: "Blade" as never, current, ...(rolled && { rolled }), expected: { inventory: 1 } });
    return result.ok ? { ...sheet, inventory: { items: result.change.items!, revision: 1 } } : undefined;
  };
  const rolled = set(blade, 5, true)!;
  expect(rolled.inventory.items[0].copy).toEqual({ charges: { current: 5, max: 5 } });
  expect(itemPrice(rolled, source)?.text).toBe("2 charges · 5 of 5 left");
  expect(bindFrom(rolled, source)).toMatchObject({ ok: true, use: { command: { kind: "spendCharge", amount: 2 } } });
  // Counted by hand afterwards, up to the same number and still knowing it.
  expect(set(set(rolled, 1)!, 5)!.inventory.items[0].copy).toEqual({ charges: { current: 5, max: 5 } });
  // One with a printed number has nothing to roll.
  expect(set(holds([row("Blade", [flash], { chargeCapacity: 3 })]), 5, true)).toBeUndefined();
});

test("a use takes the last of an item although it is attuned or counts charges, which consuming it by hand does not", () => {
  const candle = holds([row("Candle", [{ key: "gate", name: "Gate", cost: { one: true }, steps: [] }], { copy: { attuned: true, charges: { current: 2, max: 3 } } })]);
  const bound = bindFrom(candle, { kind: "item", rowId: "Candle" as never, use: "gate", item: record });
  expect(bound).toMatchObject({ ok: true, use: { command: { kind: "consumeItem", used: true } } });
  expect(applyPcSheetCommand(candle, { kind: "consumeItem", rowId: "Candle" as never, amount: 1, expected: { inventory: 1 } }).ok).toBe(false);
});

test("a mastery is offered for the weapon it was picked for, by each name the books give it, and for no other with a like name", () => {
  const armed = (picked: string, ...weapons: [name: string, kind?: string][]) => {
    const fighter = { ...klass("Fighter", 5), origin: { name: "Fighter", applied: [pcMasteryMark("mastery")], choices: [{ key: "mastery", label: "", selections: [{ key: picked, label: picked }] }] } } as unknown as PcClass;
    const items = weapons.map(([name, kind]) => row(name, [], { equipped: true, rules: { record, category: "melee weapon", weapon: { name, ...(kind && { kind }), damage: { dice: "1d6", type: "bludgeoning" }, weaponCategory: "simple", mastery: ["Topple"] } } }));
    const base = holds(items, [fighter]);
    return carriedUses(base).map(({ row: { name } }) => name);
  };
  expect(armed("weapon:greatclub", ["Club"], ["Heavy", "Club"])).toEqual([]);
  expect(armed("weapon:club", ["Greatclub"])).toEqual([]);
  expect(armed("weapon:greatclub", ["Oak", "Greatclub"])).toEqual(["Oak"]);
  for (const staff of ["Quarterstaff", "Wooden Staff", "Staff", "Staff of Fire"]) expect(armed("weapon:quarterstaff", [staff])).toEqual([staff]);
});

test.each<[Elixir, number, object]>([
  ["Healing", 3, { cost: { one: true }, timing: "bonus action", steps: [{ results: [{ kind: "heal", amount: { dice: { sides: 8 }, flat: { base: 3 } } }] }] }],
  ["Boldness", 3, { effect: { duration: { kind: "minutes", count: 1 } } }],
  ["Boldness", 15, { effect: { duration: { kind: "minutes", count: 60 } } }],
])("an elixir of %s made at level %i is drunk like a potion, without a record", (effect, level, use) => {
  const vial = { rowId: "vial", name: "Elixir", quantity: 1, copy: { artificer: { kind: "elixir", effect } } } as PcInventoryRow;
  const feature = { id: "elixir", name: "Experimental Elixir", category: "subclass", classId: "Artificer", source: { name: "Experimental Elixir", book: "EFA", catalogId: 9 }, choices: [], paragraphs: [] } as unknown as PcFeature;
  const sheet = holds([vial], [{ ...klass("Artificer", level), origin: { name: "Artificer", book: "EFA", catalogId: 8 } } as PcClass], [feature]);
  const offered = carriedUses(sheet);
  expect(offered).toMatchObject([{ item: null, use }]);
  expect(validateItemUses(offered.map(held => held.use))).toMatchObject({ ok: true });
});

test("a use says one price, a known number and only what the format names", () => {
  const issues = (patch: object) => { const checked = validateItemUses([{ ...flash, ...patch }]); return checked.ok ? [] : checked.issues.map(({ path }) => path); };
  expect(issues({})).toEqual([]);
  expect(issues({ dc: "luck" })).toEqual(["0.dc"]);
  expect(issues({ cost: { charges: 1, one: true } })).toEqual(["0.cost"]);
  expect(issues({ cost: {} })).toEqual(["0.cost"]);
  expect(issues({ pool: "breath" })).toHaveLength(1);
  expect(validateItemUses([flash, flash])).toMatchObject({ ok: false, issues: [{ path: "1.key" }] });
});
