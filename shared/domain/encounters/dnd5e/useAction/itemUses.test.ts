import { expect, test } from "vitest";
import type { Elixir } from "../../../../DTO/pcSheets/artificer.js";
import type { PcBuild, PcClass, PcFeature, PcInventoryRow, PcSheet } from "../../../../DTO/pcSheets/types.js";
import { validateItemUses, type ItemUse } from "../../../dnd5e/itemUse.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "../pcSheet.js";
import { bindUse } from "./bind.js";
import { carriedUses, itemPrice } from "./itemUses.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 15,
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 12, cha: 8 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const klass = (name: string, level: number): PcClass => ({ id: name as PcClass["id"], origin: { name }, level, hitDie: 8 });
const holds = (items: PcInventoryRow[], classes = [klass("Wizard", 5)], features: PcFeature[] = []) => {
  const build: PcBuild = { ...initialPcBuild(entity), classes, features };
  return { build, calculated: calculatePcSheet(entity, build, initialPcPlayState(), items), inventory: { items, revision: 1 } };
};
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
  const sheet = { ...holds(items), entity } as never;
  const price = (rowId: string, use: string) => itemPrice(sheet, { kind: "item", rowId: rowId as never, use });
  expect([price("Lamp", "flash"), price("Draught", "drink"), price("Bell", "ring")]).toEqual([
    { text: "2 charges · 3 of 6 left", spent: true }, { text: "One Draught · 4 left", spent: true }, undefined]);
});

test("a linked item that was never used pays from the charges its row shows, and an empty one refuses", () => {
  const bind = (current?: number, quantity = 1) => {
    const lamp = row("Lamp", [flash], { quantity, chargeCapacity: 6, ...(current !== undefined && { copy: { charges: { current, max: 6 } } }) });
    const sheet = { ...holds([lamp]), entity, play: initialPcPlayState(), vitals: { currentHp: 20, maxHp: 20, tempHp: 0, conditions: [] }, revisions: { build: 1, play: 1, inventory: 1 }, context: { authority: { kind: "persistent" }, capabilities: { commands: ["spendCharge"] } } } as unknown as PcSheet;
    return bindUse(sheet, { runId: "", actor: { instanceId: 1, templateId: 7 }, source: { kind: "item", rowId: lamp.rowId, use: "flash", item: record }, payment: { kind: "item" }, rows: [], totals: [], added: [], effect: null }, {});
  };
  expect(bind()).toMatchObject({ ok: true, use: { name: "Lamp", dc: 15, command: { kind: "spendCharge", amount: 2 } } });
  // One of several parts from the others with its first charge.
  expect(bind(undefined, 2)).toMatchObject({ ok: true });
  expect(bind(1)).toEqual({ ok: false, message: "The copy has too few charges remaining." });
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
