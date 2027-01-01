import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PcStartingChoices, PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

// Trimmed XPHB records. The gear tests exercise the same conversion used by a larger import.
const source = "XPHB";
const edition = "one";
const wizard = { name: "Wizard", source, edition, hd: { number: 1, faces: 6 }, startingEquipment: { defaultData: [{
  A: [{ item: "dagger|xphb", quantity: 2 }, "quarterstaff|xphb", "robe|xphb", { special: "Spellbook" }, "scholar's pack|xphb", { value: 500 }],
  B: [{ value: 5500 }],
}] } };
const criminal = { name: "Criminal", source, edition, startingEquipment: [{
  A: [{ item: "dagger|xphb", quantity: 2 }, "thieves' tools|xphb", "crowbar|xphb", { item: "pouch|xphb", quantity: 2 }, "traveler's clothes|xphb", { value: 1600 }],
  B: [{ value: 5000 }],
}] };
const guard = { name: "Guard", source, edition, startingEquipment: [{ A: ["spear|xphb", { value: 1200 }], B: [{ value: 5000 }] }] };
const choose = (option: PcCatalogOptionDetail, choice: PcStartingPackage["choice"] = "equipment"): PcStartingPackage =>
  ({ optionId: option.id, revision: option.revision ?? 0, choice, answers: [] });

async function world() {
  const made = await pinnedWorld({ classFile: { class: [wizard] }, backgrounds: [criminal, guard] });
  const { option, read, save, owner, levelTo, command } = made;
  const first = await option("class", wizard.name);
  const origin = await option("background", criminal.name);
  const other = await option("background", guard.name);
  const blank = await read();
  await save({ expectedRevision: blank.revisions.build, build: { ...blank.build, background: pcBuildOrigin(origin) } }, owner.token).expect(200);
  const take = async () => {
    await save(levelTo(await read(), first, 1), owner.token).expect(200);
    return read();
  };
  const claim = async (choices: PcStartingChoices, status = 200) =>
    command({ kind: "startingGear", choices, expected: (await read()).revisions }).expect(status);
  return { ...made, first, origin, other, take, claim };
}

describe("Player starting gear", () => {
  test.skipIf(!existsSync(pinnedData))("taking Sorcerer after undoing Evoker cannot pay out a second starting kit", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["sorcerer", "XPHB"], ["evoker", "WoW"]), throughLevel: 1 });
    const evoker = await app.option("class", "Evoker");
    const sorcerer = await app.option("class", "Sorcerer");
    await app.save(app.levelTo(await app.read(), evoker, 1), app.owner.token).expect(200);
    const first = await app.read();
    await app.command({ kind: "startingGear", choices: { firstClass: choose(evoker) }, expected: first.revisions }).expect(200);
    const gained = await app.read();
    expect(gained.play.coins.gp).toBe(28);
    expect(gained.inventory.items.map(item => item.name)).toContain("Arcane Focus (Crystal)");
    await app.undo(1, [evoker]);
    await app.save(app.levelTo(await app.read(), sorcerer, 1), app.owner.token).expect(200);
    const again = await app.read();
    expect(again.play.startingGear).toEqual({ firstClass: "equipment" });
    await app.command({ kind: "startingGear", choices: { firstClass: choose(sorcerer, "gold") }, expected: again.revisions }).expect(409);
    const after = await app.read();
    expect(after.inventory).toEqual(gained.inventory);
    expect(after.play.coins).toEqual(gained.play.coins);
  });

  test("both equipment packages and a trinket append to existing inventory, then survive undo and a changed background", async () => {
    const { first, origin, other, replaceInventory, take, command, read, claim, undo, change } = await world();
    await replaceInventory([{ name: "Keepsake", quantity: 1 }]);
    const before = await take();
    const choices = { firstClass: choose(first), background: choose(origin), trinket: { roll: 100 } };
    const message = { kind: "startingGear", choices, expected: before.revisions };
    const results = await Promise.all([command(message), command(message)]);
    expect(results.map(row => row.status).sort()).toEqual([200, 409]);
    const added = await read();
    expect(added.inventory.items.map(row => [row.name, row.quantity])).toEqual([
      ["Keepsake", 1], ["Dagger", 2], ["Arcane Focus (Quarterstaff)", 1], ["Robe", 1], ["Spellbook", 1], ["Scholar's Pack", 1],
      ["Dagger", 2], ["Thieves' Tools", 1], ["Crowbar", 1], ["Pouch", 2], ["Traveler's Clothes", 1], ["Hero’s funeral urn", 1],
    ]);
    expect(added.play.coins.gp).toBe(21);
    expect(added.play.startingGear).toEqual({ firstClass: "equipment", background: "equipment", trinket: 100 });
    expect(added.inventory.items[0].rowId).toBe(before.inventory.items[0].rowId);
    expect(new Set(added.inventory.items.map(row => row.rowId)).size).toBe(added.inventory.items.length);
    await claim({ firstClass: choose(first, "gold") }, 409);
    await undo(1, [first, origin, other]);
    await change({ kind: "background", to: pcBuildOrigin(other) }, [origin, other]);
    const again = await take();
    expect(again.play.startingGear).toEqual(added.play.startingGear);
    await claim({ firstClass: choose(first), background: choose(other) }, 409);
    await claim({ trinket: { roll: 20 } }, 409);
    expect((await read()).inventory).toEqual(added.inventory);
  });

  test("background money at Origin and class money later, with no items, award exactly 50 plus 55 GP", async () => {
    const { first, origin, take, claim, read } = await world();
    await claim({ firstClass: choose(first) }, 409);
    await claim({ background: choose(origin, "gold") });
    expect((await take()).play.coins.gp).toBe(50);
    await claim({ firstClass: choose(first, "gold") });
    const saved = await read();
    expect(saved.play.coins.gp).toBe(105);
    expect(saved.revisions.inventory).toBe(0);
    expect(saved.inventory.items).toEqual([]);
  });

  test("reject forged, stale and mixed-invalid selections atomically and allow manual acknowledgement", async () => {
    const { first, origin, other, take, command, claim, read, save, levelTo } = await world();
    const { revisions } = await take();
    const valid = { firstClass: choose(first, "gold") };
    await command({ kind: "startingGear", expected: revisions, choices: { ...valid, gp: 99 } }).expect(400);
    await claim({ trinket: { roll: 101 } }, 400);
    await claim({ ...valid, background: choose(other) }, 409);
    await claim({ ...valid, background: { ...choose(origin), revision: 500 } }, 409);
    await claim({ ...valid, background: { ...choose(origin), answers: [{ key: "item-0", value: "Sword" }] } }, 409);
    expect((await read()).revisions).toEqual(revisions);
    await claim({ background: choose(origin, "manual"), trinket: { manual: true } });
    const saved = await read();
    expect(saved.play.startingGear).toEqual({ background: "manual", trinket: "manual" });
    expect(saved.play.coins.gp).toBe(0);
    expect(saved.inventory.items).toEqual([]);
    await save(levelTo(saved, first, 2)).expect(200);
    await claim(valid, 409);
  });

  test("another player and any stale build, play or inventory revision cannot append a package", async () => {
    const { origin, first, take, command, read, replaceInventory } = await world();
    const atOrigin = await read();
    const justLeveled = await take();
    const choices = { background: choose(origin), firstClass: choose(first) };
    const message = { kind: "startingGear", choices };
    const outsider = await createPlayer();
    await command({ ...message, expected: justLeveled.revisions }, outsider.token).expect(404);
    await command({ ...message, expected: { ...justLeveled.revisions, build: atOrigin.revisions.build } }).expect(409);
    await command({ kind: "addCoin", coin: "gp", amount: 1, expected: { play: justLeveled.revisions.play } }).expect(200);
    await command({ ...message, expected: justLeveled.revisions }).expect(409);
    const purse = await read();
    await replaceInventory([{ name: "Family ring", quantity: 1 }]);
    await command({ ...message, expected: purse.revisions }).expect(409);
    const fresh = await read();
    expect(fresh.play.startingGear).toBeUndefined();
    expect(fresh.play.coins.gp).toBe(1);
    expect(fresh.inventory.items).toMatchObject([{ name: "Family ring" }]);
    await command({ ...message, expected: fresh.revisions }).expect(200);
    expect((await read()).play.coins.gp).toBe(22);
  });

  test("even a GM gets only player-visible, published links", async () => {
    const { first, origin, take, command, claim, read, http, gm } = await world();
    const plan = buildItemImportPlan({
      items: { item: [{ name: "Robe", source, type: "G|XPHB" }, { name: "Crowbar", source, type: "G|XPHB" }] },
      base: { baseitem: [] }, variants: { magicvariant: [] },
    });
    expect((await import5eToolsItems(plan, { revision: "pinned" })).failed).toBe(0);
    await take();
    await claim({ background: choose(origin) });
    const visible = await read();
    expect(visible.inventory.items.find(row => row.name === "Crowbar")?.itemId).toEqual(expect.any(Number));
    const list = await asToken(http.get("/api/dnd5e/items?search=Robe"), gm.token).expect(200);
    const robe = (list.body.items as { id: number; name: string }[]).find(row => row.name === "Robe")!;
    await asToken(http.put(`/api/dnd5e/items/${robe.id}/visibility`), gm.token).send({ scope: "library", hidden: true }).expect(200);
    await command({ kind: "startingGear", expected: visible.revisions, choices: { firstClass: choose(first) } }, gm.token).expect(200);
    const row = (await read(gm.token)).inventory.items.find(item => item.name === "Robe");
    expect(row).toBeDefined();
    expect(row?.itemId).toBeUndefined();
    const player = await read();
    expect(player.inventory.items.find(item => item.name === "Robe")).toEqual(row);
    expect(player.inventory.items.find(item => item.name === "Crowbar")?.itemId).toEqual(expect.any(Number));
  });
});
