import { expect, test } from "vitest";
import type { Item, ItemInput } from "shared/domain/dnd5e/item.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { carriedUses, itemCastOf } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import type { UseActionRequest, UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { itemUsesOf } from "src/imports/5etools/convert/itemUses/index.js";
import { lockInventoryForWrite, storeLockedInventory } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { asToken } from "../../support/http.js";
import { rebuild } from "../../support/markedHunt.js";

// What something carried does, through the same form, record and Undo as a spell or a feature. Only what it is paid with is its own.

const one = { who: "creatures", count: { base: 1 } } as const;
const USES: Record<"draught" | "lamp", ItemUse> = {
  draught: { key: "drink", name: "Drink", timing: "bonus action", cost: { one: true }, steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 4 }, flat: { base: 2 } } }] }] },
  lamp: { key: "flash", name: "Flash", timing: "action", cost: { charges: 2 }, dc: 15, steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [
    { on: "landed", kind: "damage", damageTypes: ["radiant"], half: true, amount: { dice: { base: 4, sides: 6 } } }, { on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "blinded" }] } },
};

/** Lin carries three draughts, two lamps of six charges in one row and a wand that casts Burst at level 4 with a DC of 16. */
async function itemTable() {
  const t = await useTable();
  const input = (name: string, details: ItemInput["details"]): ItemInput => ({ name, source: "IRONVALE", category: "wondrous item", rarity: "uncommon", requiresAttunement: false, aliases: [], details });
  const make = async (made: ItemInput) => {
    const answer = await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({ ...made, placement: { campaignIds: null, hidden: false } });
    expect([answer.status, answer.text]).toEqual([201, expect.any(String)]);
    return (answer.body as { item: Item }).item;
  };
  const lamp = input("Sun Lamp", { charges: 6, uses: [USES.lamp] });
  const items = { draught: await make(input("Red Draught", { uses: [USES.draught] })), lamp: await make(lamp),
    wand: await make(input("Wand of Bursts", { charges: 5, effects: [{ kind: "spell", name: "burst", source: "IRONVALE", level: 4, saveDc: 16, cost: { kind: "charges", amount: 3 } }] })) };
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token).send({ items: [
    { name: "Red Draught", itemId: items.draught.id, quantity: 3 }, { name: "Sun Lamp", itemId: items.lamp.id, quantity: 2 }, { name: "Wand of Bursts", itemId: items.wand.id, quantity: 1, equipped: true }] }).expect(200);
  const held = async (key: string) => carriedUses(await t.sheet()).find(({ use }) => use.key === key)!;
  /** A use of something carried, with what the table filled in. */
  const use = async (key: string, intent: Partial<UseIntent> = {}, rest: Partial<UseActionRequest> = {}) => {
    const { row, use: found, item } = await held(key);
    return t.request({ source: { kind: "item", rowId: row.rowId as never, use: key, item }, payment: { kind: found.cost ? "item" : "none" }, ...intent }, rest);
  };
  /** What is in the bag: how many, and the charges of those that count them. */
  const bag = async () => (await t.sheet()).inventory.items.map(({ name, quantity, copy }) => [name, quantity, ...copy?.charges ? [copy.charges.current] : []]);
  const editLamp = async (uses: ItemUse[]) => { await asToken(t.http.put(`/api/dnd5e/items/${items.lamp.id}`), t.gm.token).send({ ...lamp, details: { ...lamp.details, uses } }).expect(200); };
  return { ...t, items, useItem: use, bag, editLamp };
}
const FULL = [["Red Draught", 3], ["Sun Lamp", 2], ["Wand of Bursts", 1]];
const summaries = (text: string) => (JSON.parse(text) as { entries: { summary: string }[] }).entries.map(({ summary }) => summary);

test("a potion on somebody else is used up, marks the bonus action, and one Undo puts everything back", async () => {
  const t = await itemTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const drink = await t.useItem("drink", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 7 }] });
  const operation = await t.accept(drink);
  expect([(await t.member(ORIN)).currentHp, await t.bag()]).toEqual([12, [["Red Draught", 2], ...FULL.slice(1)]]);
  expect((await t.entry(operation, t.gm))!.correction).toMatchObject({ outcomes: expect.arrayContaining([
    expect.objectContaining({ kind: "item", subject: "Red Draught", after: true }),
  ]) });
  expect(await t.apply(drink)).toEqual({ success: true, recovered: true });
  // The other player reads what it healed. What Lin carries stays unnamed, as a feature's name does.
  const read = await t.historyText(t.sam, { mine: 0 });
  expect([summaries(read).some(line => line.includes("Healing 7")), read.includes("Red Draught")]).toEqual([true, false]);
  // Another of the same stack goes in between. Each Undo brings back its own.
  const second = await t.accept(await t.useItem("drink", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 2 }] }));
  expect(await t.undo(operation)).toBe(true);
  expect([(await t.member(ORIN)).currentHp, (await t.bag())[0]]).toEqual([5, ["Red Draught", 2]]);
  expect(await t.undo(second)).toBe(true);
  expect(await t.bag()).toEqual(FULL);
  // Again, and a Redo takes it out of the bag once more.
  expect(await t.undo(operation)).toBe(true);
  expect([(await t.member(ORIN)).currentHp, (await t.bag())[0]]).toEqual([12, ["Red Draught", 2]]);
});

test("the last one leaves the bag, and its Undo returns the row that then offers it again", async () => {
  const t = await itemTable();
  const drink = async () => t.accept(await t.useItem("drink", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 1 }] }));
  await drink(); await drink();
  const last = await drink();
  expect((await t.bag()).map(([name]) => name)).toEqual(["Sun Lamp", "Wand of Bursts"]);
  expect(await t.undo(last)).toBe(true);
  expect(await t.bag()).toContainEqual(["Red Draught", 1]);
  await drink();
});

test("a charged item saves against its own DC, pays from one copy of the stack, and is refused once that is empty", async () => {
  const t = await itemTable();
  const flash = async () => t.useItem("flash", { rows: [t.row(CAPTAIN, "landed"), t.row(ORIN, "resisted")], totals: [{ step: 0, result: 0, amount: 10 }], effect: { kind: "own" } },
    { saveDc: 15, defenses: t.plain([0, CAPTAIN], [0, ORIN]) });
  const request = await flash();
  expect(await t.apply({ ...request, saveDc: 11 }, t.table)).toMatchObject({ success: false });
  expect((await t.apply({ ...request, intent: { ...request.intent, payment: { kind: "none" } } }, t.table)).error).toBe("Flash is paid with the item.");
  const operation = await t.accept(request, t.table);
  expect([(await t.member(CAPTAIN)).currentHp, (await t.member(ORIN)).currentHp, await t.effects()]).toEqual([20, 15, [{ name: "Sun Lamp", on: [CAPTAIN] }]]);
  expect((await t.stored()).effects!.applications[0].preset).toMatchObject({ kind: "item", key: "flash" });
  expect((await t.bag()).filter(([name]) => name === "Sun Lamp")).toEqual(expect.arrayContaining([["Sun Lamp", 1], ["Sun Lamp", 1, 4]]));
  expect(await t.undo(operation, true)).toBe(true);
  expect([(await t.member(CAPTAIN)).currentHp, await t.effects(), (await t.bag()).filter(([name]) => name === "Sun Lamp").flatMap(([, , charges]) => charges ?? [])]).toEqual([30, [], []]);

  // A player's request waits for the GM, and nothing is paid until then.
  const ask = await flash(), { useId, controllerRevision, intent } = ask, before = await t.bag();
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent: { ...intent, rows: [t.row(CAPTAIN)], totals: [] } }).expect(200);
  expect([await t.pending(t.gm), await t.bag()]).toMatchObject([[{ useId, name: "Sun Lamp", dc: 15 }], before]);
  await t.accept({ ...ask, proposalRevision: 1 }, t.table);
  expect(await t.pending(t.gm)).toEqual([]);

  const spent = async () => (await t.apply(await flash(), t.table)).error;
  const used = [];
  for (let turn = 0; turn < 8 && used.at(-1) === undefined; turn += 1) used.push(await spent());
  expect(used.at(-1)).toMatch(/charge/i);
});

test("a price that grows with what is spent takes all of it or nothing, and Undo and Redo move the damage and the charges together", async () => {
  const t = await itemTable();
  await t.editLamp(itemUsesOf("named:baba yaga's pestle|tce")!);
  // One copy, so that every price comes off the same six charges.
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token).send({ items: [{ name: "Sun Lamp", itemId: t.items.lamp.id, quantity: 1 }] }).expect(200);
  const strike = async (key: string) => t.useItem(key, { rows: [t.row(CAPTAIN)], totals: [{ step: 0, result: 0, amount: 12 }] }, { defenses: t.plain([0, CAPTAIN]) });
  const seen = async () => [(await t.member(CAPTAIN)).currentHp, (await t.sheet()).inventory.items[0].copy?.charges?.current];
  await t.accept(await strike("force-with-3-charges"), t.table);
  expect(await seen()).toEqual([18, 3]);
  const two = await t.accept(await strike("force-with-2-charges"), t.table);
  expect(await seen()).toEqual([6, 1]);
  // One charge is left, and two are asked for.
  expect(await t.apply(await strike("force-with-2-charges"), t.table)).toMatchObject({ success: false, error: expect.stringMatching(/charge/i) });
  expect(await seen()).toEqual([6, 1]);
  expect(await t.undo(two, true)).toBe(true);
  expect(await seen()).toEqual([18, 3]);
  expect(await t.undo(two, true)).toBe(true);
  expect(await seen()).toEqual([6, 1]);
});

test("charges are told in the review, for one use and for two of one copy together, and nobody puts them back unseen", async () => {
  const t = await itemTable();
  const beam: ItemUse = { key: "flash", name: "Flash", timing: "bonus action", cost: { charges: 2 }, steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 4 } } }] }] };
  await t.editLamp([beam]);
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const heal = async () => t.accept(await t.useItem("flash", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 3 }] }));
  const charges = (outcomes: { kind: string }[] | undefined) => outcomes?.filter(({ kind }) => kind === "resource");
  const line = (before: number, after: number) => [{ kind: "resource", instanceId: LIN, name: expect.any(String), subject: "Sun Lamp charges", before, after }];
  const told = async (operation: string, who = t.gm) => { const found = (await t.entry(operation, who))?.correction; return found?.ok ? [found.review, charges(found.outcomes)] : found; };
  const first = await heal();
  expect(await told(first)).toEqual([true, line(4, 6)]);
  expect(await t.undo(first, true)).toBe(true);
  expect(await told(first)).toEqual([true, line(6, 4)]);
  expect(await t.undo(first, true)).toBe(true);

  // The copy that was split off is the one that pays again.
  const copy = (await t.sheet()).inventory.items.find(({ copy: state }) => state?.charges)!, next = await t.useItem("flash", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 1 }] });
  await t.accept({ ...next, intent: { ...next.intent, source: { ...next.intent.source, rowId: copy.rowId } as never } });
  const group = async (kind: "rewind" | "redo") => {
    const { body } = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${first}/rewind-preview`), t.gm.token).query({ kind }).expect(200);
    const review = body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(body));
    return review;
  };
  const rewind = await group("rewind");
  expect([rewind.review, charges(rewind.outcomes)]).toEqual([true, line(2, 6)]);
  expect(await t.correct(t.table, rewind.preview)).toEqual({ success: true });
  expect(charges((await group("redo")).outcomes)).toEqual(line(6, 2));
});

test("the last of an attuned item comes back at its place with what it does for its bearer, unless another copy is attuned by then", async () => {
  const t = await itemTable();
  const { body } = await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({ name: "Votive", source: "IRONVALE", category: "wondrous item", rarity: "rare", requiresAttunement: true, aliases: [],
    details: { effects: [{ kind: "add", to: "ac", amount: 1 }], uses: [{ key: "gate", name: "Gate", cost: { one: true }, steps: [] }] }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const votive = { name: "Votive", itemId: (body as { item: Item }).item.id, quantity: 1, equipped: true };
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token).send({ items: [{ name: "Rope", quantity: 1 }, votive, { name: "Tent", quantity: 1 }, { ...votive, equipped: false }] }).expect(200);
  const attune = async (at: number, kind: "attune" | "endAttunement") => {
    const { inventory, revisions: { build, inventory: bag } } = await t.sheet();
    await asToken(t.http.post(t.path("/commands")), t.gm.token).send({ kind, rowId: inventory.items[at].rowId, completedRest: true, expected: { ...(kind === "attune" && { build }), inventory: bag } }).expect(200);
  };
  /** The bag as it lies, and the Armor Class of the sheet and of the stat block. */
  const read = async () => {
    const { inventory, calculated } = await t.sheet();
    const { entity } = (await asToken(t.http.get(`/api/dnd5e/entities/${t.lin}`), t.gm.token).expect(200)).body as { entity: { ac: number } };
    return [inventory.items.map(({ name, equipped, copy }) => [name, !!equipped, !!copy?.attuned]), calculated.ac.total, entity.ac];
  };
  await attune(1, "attune");
  const before = await read(), [bag, ac] = before as [unknown[], number, number];
  expect(before).toEqual([[["Rope", false, false], ["Votive", true, true], ["Tent", false, false], ["Votive", false, false]], ac, ac]);
  const operation = await t.accept(await t.useItem("gate")), after = [bag.filter((_row, at) => at !== 1), ac - 1, ac - 1];
  expect(await read()).toEqual(after);
  expect(await t.undo(operation)).toBe(true);
  expect(await read()).toEqual(before);
  expect(await t.undo(operation)).toBe(true);
  expect(await read()).toEqual(after);
  await attune(2, "attune");
  expect(await t.undo(operation)).toMatchObject({ ok: false, reason: "resource" });
  await attune(2, "endAttunement");
  expect(await t.undo(operation)).toBe(true);
  expect(await read()).toEqual(before);
});

test("what an item does is read from the Compendium as it is now, and a running effect keeps its own copy", async () => {
  const t = await itemTable();
  const flash = await t.useItem("flash", { rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 10 }], effect: { kind: "own" } }, { saveDc: 15, defenses: t.plain([0, CAPTAIN]) });
  await t.accept(flash, t.table);
  await t.editLamp([{ ...USES.lamp, dc: 17, effect: { duration: { kind: "manual" }, conditions: [{ name: "deafened" }] } }]);
  expect((await t.apply({ ...flash, useId: crypto.randomUUID() }, t.table)).error).toBe("This item changed in the Compendium. Open it again.");
  expect((await t.stored()).effects!.applications[0].snapshot.conditions).toMatchObject([{ name: "blinded" }]);
  const again = await t.useItem("flash", { rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 1 }], effect: { kind: "own" } }, { saveDc: 17, defenses: t.plain([0, CAPTAIN]) });
  await t.accept(again, t.table);
  await t.editLamp([]);
  expect((await t.apply({ ...again, useId: crypto.randomUUID() }, t.table)).error).toBe("Nothing carried offers this now.");
});

test("a spell that an item casts goes by the spell's own rules, with the item's level, DC and charges", async () => {
  const t = await itemTable(), sheet = await t.sheet();
  const source = sheet.calculated.itemSpells[0], cast = itemCastOf(source, source.spells[0])!;
  const item = sheet.inventory.items.find(({ rowId }) => rowId === source.rowId)!.rules!.record!;
  const get = async (path: string) => (await t.http.get(`/api/dnd5e/spells${path}`).set("Authorization", `Bearer ${t.gm.token}`).expect(200)).body;
  const listed = ((await get("")).spells as { id: number; name: string }[]).find(({ name }) => name === "burst")!;
  const { id, revision } = (await get(`/${listed.id}`)).spell as { id: number; revision: number };
  const request = t.request({ source: { ...cast, item, spell: { id, revision } }, payment: { kind: "item" }, rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 12 }] }, { saveDc: 16, defenses: t.plain([0, CAPTAIN]) });
  const wand = async () => [(await t.member(CAPTAIN)).currentHp, (await t.bag()).find(([name]) => name === "Wand of Bursts"), await t.left("slot:3")];
  const operation = await t.accept(request, t.table);
  expect(await wand()).toEqual([18, ["Wand of Bursts", 1, 2], 2]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^burst · level 4/);
  expect((await t.apply({ ...request, useId: crypto.randomUUID() }, t.table)).error).toMatch(/charge/i);
  expect(await t.undo(operation, true)).toBe(true);
  expect((await wand())[0]).toBe(30);
});

test("an Experimental Elixir in the bag is drunk as a potion is, and its Undo puts it back", async () => {
  const t = await useTable();
  await rebuild(t.lin, build => {
    build.classes.push({ id: "smith", level: 3, hitDie: 8, origin: { name: "Artificer", book: "EFA", catalogId: 1, choices: [] }, subclass: { name: "Alchemist", book: "EFA", catalogId: 1, choices: [] } } as never);
    build.features.push({ id: "elixir", name: "Experimental Elixir", category: "subclass", classId: "smith", source: { name: "Experimental Elixir", book: "EFA", catalogId: 1 }, choices: [], paragraphs: [], timing: "other" } as never);
  });
  await withTransaction(dnd5ePool, async connection => {
    const gm = { isGm: true, campaignId: null } as const, locked = await lockInventoryForWrite(connection, t.lin, gm);
    await storeLockedInventory(connection, locked!, [{ name: "Elixir of Boldness", quantity: 1, copy: { artificer: { kind: "elixir", effect: "Boldness" } } }], gm);
  });
  const sheet: PcSheet = await t.sheet(), [{ row, use, item }] = carriedUses(sheet);
  expect([use.key, item]).toEqual(["drink", null]);
  const operation = await t.accept(t.request({ source: { kind: "item", rowId: row.rowId as never, use: "drink", item: null }, payment: { kind: "item" }, rows: [t.row(ORIN)], effect: { kind: "own" } }));
  expect([await t.effects(), (await t.sheet()).inventory.items]).toEqual([[{ name: "Elixir of Boldness", on: [ORIN] }], []]);
  expect(await t.undo(operation)).toBe(true);
  expect([await t.effects(), (await t.sheet()).inventory.items.map(({ copy }) => copy?.artificer)]).toEqual([[], [{ kind: "elixir", effect: "Boldness" }]]);
});

test("a dragon's weapon keeps the type its player chose, and a change in the fight leaves what was dealt, its Undo and its Redo alone", async () => {
  const t = await useTable();
  const made = await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({ name: "Dragon Blade", source: "IRONVALE", category: "melee weapon", rarity: "rare", requiresAttunement: false, aliases: [],
    details: { damage: { dice: "1d8", type: "slashing" }, effects: [{ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, types: ["cold", "fire"], only: { with: ["this"] }, fixed: true }] },
    placement: { campaignIds: null, hidden: false } });
  expect([made.status, made.text]).toEqual([201, expect.any(String)]);
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token).send({ items: [{ name: "Dragon Blade", itemId: (made.body as { item: Item }).item.id, quantity: 1, equipped: true }] }).expect(200);
  const choose = async (damageType: string | undefined, status = 200, who = t.mira) => {
    const { revisions, inventory } = await t.sheet();
    await asToken(t.http.post(t.path("/commands")), who.token).send({ kind: "setDamageType", rowId: inventory.items[0].rowId, damageType, expected: { inventory: revisions.inventory } }).expect(status);
  };
  const deals = async () => (await t.sheet()).calculated.suggestedAttacks[0].damageValues.at(-1)!.type;
  const seen = [await deals()];
  await choose("acid", 409);
  await choose("plaid", 400);
  await choose("fire");
  seen.push(await deals());

  // Ten damage of the type that the sheet gives for it, written down beside a use. Then the type is changed while the fight runs.
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const hit = t.use("mend", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 1 }], added: [{ kind: "damage", target: t.copy(CAPTAIN), amount: 10, damageType: await deals() }] },
    { defenses: t.plain([1, CAPTAIN]) });
  const before = (await t.member(CAPTAIN)).currentHp, operation = await t.accept(hit, t.table);
  const recorded = async () => JSON.stringify((await dnd5ePool.query("SELECT * FROM encounter_actions WHERE encounter_id = ?", [t.encounterId]))[0]);
  const record = await recorded();
  const portions = (JSON.parse(record) as { payload: { actionUse?: { steps: { damage: { command: { portions: unknown } }[] }[] } } }[])
    .flatMap(({ payload }) => payload.actionUse?.steps.flatMap(step => step.damage.map(({ command }) => command.portions)) ?? []);
  expect([(await t.member(CAPTAIN)).currentHp, portions]).toEqual([before - 10, [[{ amount: 10, damageType: "fire" }]]]);
  await choose("cold");
  seen.push(await deals());
  expect([(await t.member(CAPTAIN)).currentHp, await recorded()]).toEqual([before - 10, record]);
  expect(await t.undo(operation, true)).toBe(true);
  expect([(await t.member(CAPTAIN)).currentHp, await deals()]).toEqual([before, "cold"]);
  expect(await t.undo(operation, true)).toBe(true);
  expect([(await t.member(CAPTAIN)).currentHp, await deals()]).toEqual([before - 10, "cold"]);
  // A new save of the whole bag keeps it. The GM takes it back.
  const { items } = (await t.sheet()).inventory;
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token).send({ items: items.map(({ rowId, name, itemId, quantity }) => ({ rowId, name, itemId, quantity, equipped: true, notes: "Heavy." })) }).expect(200);
  seen.push(await deals());
  await choose(undefined, 200, t.gm);
  expect([...seen, await deals()]).toEqual(["cold or fire", "fire", "cold", "cold", "cold or fire"]);
});
