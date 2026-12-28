import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Item, ItemListResult } from "shared/domain/dnd5e/item.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { monkActions } from "shared/domain/encounters/dnd5e/pcMonk/actions.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { itemSources } from "../../fixtures/5eToolsItems.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const belt = "+2 Dragonhide Belt", wraps = "+3 Wraps of Unarmed Power", tattoo = "Eldritch Claw Tattoo", insignia = "Insignia of Claws";
const pieces = [belt, wraps, tattoo, insignia];

async function monkGear() {
  const t = await pinnedWorld({ classFile: pinnedClasses(["monk", "XPHB"]) });
  await t.save(t.levelTo(await t.read(), await t.option("class", "Monk"), 11)).expect(200);
  const pinned = JSON.parse(readFileSync(join(pinnedData, "items.json"), "utf8")) as { item: { name: string }[] };
  const items = pinned.item.filter(row => pieces.includes(row.name));
  await import5eToolsItems(buildItemImportPlan(itemSources({ items, groups: [], bases: [], variants: [] })), { revision: "pinned" });
  const catalog = (await asToken(t.http.get("/api/dnd5e/items?specifics=true&limit=100"), t.gm.token).expect(200)).body as ItemListResult;
  const id = (name: string) => catalog.items.find(item => item.name === name)!.id;
  const custom = (await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({
    name: "+1 Wraps of Unarmed Power", source: "XDMG", category: "wondrous item", rarity: "uncommon",
    requiresAttunement: false, aliases: [], details: { description: "Handmade" }, placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { item: Item };
  await t.replaceInventory([
    ...pieces.map(name => ({ name, itemId: id(name), quantity: 1, equipped: true })),
    { name: custom.item.name, itemId: custom.item.id, quantity: 1, equipped: true },
    { name: wraps, quantity: 1, equipped: true },
  ]);
  const row = async (name: string) => (await t.read()).inventory.items.find(item => item.itemId === id(name))!.rowId;
  const command = async (body: object, status = 200) => {
    const { revisions } = await t.read();
    await t.command({ ...body, expected: revisions }).expect(status);
    return t.read();
  };
  const attune = async (name: string) => command({ kind: "attune", rowId: await row(name), completedRest: true, prerequisiteMet: true });
  const hide = async (name: string, hidden = true) =>
    asToken(t.http.put(`/api/dnd5e/items/${id(name)}/visibility`), t.gm.token).send({ scope: "library", hidden }).expect(200);
  return { ...t, id, row, command, attune, hide };
}

const strike = (sheet: PcSheet) => sheet.calculated.attacks.find(attack => attack.id === "unarmed:strike")!;
const points = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.label === "Focus Points")!;

describe.skipIf(!existsSync(pinnedData))("Monk equipment through the import, inventory and player commands", () => {
  test("attunement, item visibility and the saved dawn lock govern Focus recovery", async () => {
    const t = await monkGear();
    const before = await t.read();
    expect(monkActions(before)?.dc).toBe(15);
    const recover = { kind: "monk", action: "belt-" + await t.row(belt), option: "recover", rolls: [3] };
    await t.command({ kind: "spendPool", poolId: points(before).id, amount: 8 });
    await t.command(recover, 409);
    const worn = await t.attune(belt);
    expect(monkActions(worn)?.dc).toBe(17);
    await t.command({ ...recover, rolls: [11] }, 409);
    expect(points(await t.command(recover)).current).toBe(6);
    await t.command(recover, 409);
    await t.hide(belt);
    expect(monkActions(await t.read())?.dc).toBe(15);
    await t.command({ kind: "monk", action: "dawn", option: "reset" });
    await t.command(recover, 409);
    await t.hide(belt, false);
    expect(points(await t.command({ ...recover, rolls: [10] })).current).toBe(11);
  });

  test("actual item bonuses stack once and never follow an edited or custom namesake", async () => {
    const t = await monkGear();
    expect(strike(await t.read())).toMatchObject({ rollValue: 10, damageValues: [{ expression: "1d10+6" }] });
    expect(strike(await t.attune(tattoo))).toMatchObject({ rollValue: 11, damageValues: [{ expression: "1d10+7" }] });
    const maul = { kind: "monk", action: "maul-" + await t.row(tattoo), option: "maul" };
    expect(strike(await t.command(maul))).toMatchObject({ range: "15 ft", damageValues: [
      { expression: "1d10+7" }, { type: "force", expression: "1d6" },
    ] });
    await t.command(maul, 409);
    await t.hide(tattoo);
    expect(strike(await t.read())).toMatchObject({ rollValue: 10, damageValues: [{ expression: "1d10+6" }] });
    const url = `/api/dnd5e/items/${t.id(wraps)}`;
    const { item } = (await asToken(t.http.get(url), t.gm.token).expect(200)).body as { item: Item };
    await asToken(t.http.put(url), t.gm.token).send({ name: item.name, source: item.source, category: item.category,
      rarity: item.rarity, requiresAttunement: item.requiresAttunement, aliases: [], details: { description: "Local version" } }).expect(200);
    expect(strike(await t.read())).toMatchObject({ rollValue: 7, damageValues: [{ expression: "1d10+3" }] });
    await t.hide(insignia);
    expect(strike(await t.read())).toMatchObject({ rollValue: 6, damageValues: [{ expression: "1d10+2" }] });
  });
});
