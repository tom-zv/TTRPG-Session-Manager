import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ItemListResult } from "shared/domain/dnd5e/item.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { itemSources } from "../../fixtures/5eToolsItems.js";
import { LIN, reactionTable } from "../../fixtures/reactionTable.js";
import { asToken } from "../../support/http.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { expected, hasWizard, held, sourceId, wizardItems, wizardWorld } from "../../support/wizard.js";

async function armor(made: Awaited<ReturnType<typeof wizardWorld>>) {
  const read = (file: string, key: string) => (JSON.parse(readFileSync(join(pinnedData, file), "utf8")) as
    Record<string, { name: string; source: string }[]>)[key];
  const bases = read("items-base.json", "baseitem").filter(row => row.source === "XPHB"
    && ["Studded Leather Armor", "Chain Mail", "Chain Shirt", "Shield", "Half Plate Armor", "Plate Armor"].includes(row.name));
  const variants = read("magicvariants.json", "magicvariant").filter(row => row.name === "Elven Chain" || row.name === "Plate Armor of Etherealness (*)");
  await import5eToolsItems(buildItemImportPlan(itemSources({ items: [], groups: [], bases, variants })), { revision: "pinned" });
  const { items } = (await asToken(made.http.get("/api/dnd5e/items").query({ specifics: true }), made.gm.token).expect(200)).body as ItemListResult;
  return (name: string) => ({ name, itemId: items.find(row => row.name === name)!.id, quantity: 1, equipped: true });
}

describe.skipIf(!hasWizard)("wearing armor without training", () => {
  test("Elven Chain trains only its own wearer. Armor blocks the player’s slots, rituals, charged and per-rest item spells, never manual adjustments", async () => {
    const made = await wizardWorld(["Shield", "Alarm"]);
    const suit = await armor(made);
    const [wand, circlet] = await wizardItems(made, ["Wand of Magic Missiles", "Circlet of Blasting"], "XDMG");
    const original = await made.prepare(await made.start(1, ["Shield", "Alarm"]), "Shield");
    const stowed = { ...suit("Studded Leather Armor"), equipped: false };
    await made.replaceInventory([stowed, suit("Shield")]);
    let sheet = await made.read();
    expect(sheet.calculated.untrainedArmor).toBeUndefined();
    expect(sheet.calculated.ac.total).toBe(original.calculated.ac.total);
    for (const name of ["Elven Chain Mail", "Elven Chain Shirt"]) {
      await made.replaceInventory([suit(name)]);
      sheet = await made.read();
      expect(sheet.inventory.items[0].rules?.armorTraining).toBe(true);
      expect(sheet.calculated.untrainedArmor).toBeUndefined();
    }
    await made.replaceInventory([suit("Studded Leather Armor"), { ...wand, equipped: true }, { ...circlet, equipped: true }]);
    sheet = await made.read();
    expect(sheet.calculated.untrainedArmor?.categories).toEqual(["light"]);
    const spell = (name: string) => {
      const source = sheet.calculated.itemSpells.find(row => row.item === name)!;
      const { name: spellName, cost, poolId } = source.spells[0];
      return { kind: "castItem", expected: sheet.revisions, rowId: source.rowId, name: spellName,
        payment: cost.kind === "perRest" ? { kind: "perRest", poolId } : cost };
    };
    const normal = (name: string, payment: object) =>
      ({ kind: "cast", expected: expected(sheet), sourceId, spellId: held(sheet, name).id, payment });
    for (const body of [normal("Shield", { kind: "slot", poolId: "slot:1" }), normal("Alarm", { kind: "ritual" }), spell(wand.name), spell(circlet.name)]) {
      const result = await made.command(body).expect(409);
      expect(result.body.message).toContain("light armor");
    }
    expect((await made.read()).revisions).toEqual(sheet.revisions);
    const inventory = sheet.revisions.inventory;
    const manual = await made.run(sheet, { kind: "spendCharge", rowId: spell(wand.name).rowId, amount: 1, expected: { inventory } });
    expect(manual.inventory.items[1].copy?.charges?.current).toBe(6);
    const rows = manual.inventory.items.map(({ name, rowId, itemId, quantity }) => ({ name, rowId, itemId, quantity, equipped: name !== stowed.name }));
    await made.replaceInventory(rows);
    sheet = await made.read();
    expect(sheet.calculated.untrainedArmor).toBeUndefined();
    await made.command({ ...spell(wand.name), payment: { kind: "atWill" } }).expect(409);
    await made.command({ ...spell(wand.name), payment: { kind: "charges", amount: 2 } }).expect(409);
    const old = spell(circlet.name);
    sheet = await made.run(sheet, spell(wand.name));
    expect(sheet.inventory.items[1].copy?.charges?.current).toBe(5);
    await made.command(old).expect(409);
    sheet = await made.run(sheet, spell(circlet.name));
    expect(sheet.calculated.pools.find(row => row.id === sheet.calculated.itemSpells[1].spells[0].poolId)?.current).toBe(0);
    sheet = await made.run(sheet, normal("Alarm", { kind: "ritual" }));
    sheet = await made.cast(sheet, "Shield", 1);
    expect(sheet.play.spent["slot:1"]).toBe(1);
  });

  test("commanding a Driftglobe or worn Etherealness armor pays its daily use without casting, and dawn restores the doffed suit", async () => {
    const made = await wizardWorld(["Shield"]);
    const suit = await armor(made);
    const [globe] = await wizardItems(made, ["Driftglobe"], "XDMG");
    await made.start(1, ["Shield"]);
    const plate = suit("Half Plate Armor of Etherealness");
    await made.replaceInventory([globe, { ...plate, equipped: false }]);
    let sheet = await made.read();
    const rowId = sheet.inventory.items[1].rowId;
    sheet = await made.run(sheet, {
      kind: "attune", rowId, completedRest: true, prerequisiteMet: true,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory },
    });
    expect(sheet.inventory.items.map(row => row.rules?.directMagic)).toEqual(["driftglobe", "etherealArmor"]);
    expect(sheet.calculated.itemSpells.map(row => row.item)).toEqual([globe.name]);
    const wearPlate = async (equipped: boolean) => {
      await made.replaceInventory(sheet.inventory.items.map(({ rowId: id, name, itemId, quantity }) =>
        ({ rowId: id, name, itemId, quantity, equipped: id === rowId && equipped })));
      return made.read();
    };
    sheet = await made.rest(await wearPlate(true), "long");
    expect(sheet.calculated.untrainedArmor?.categories).toContain("medium");
    expect(sheet.play.wizards?.[0]?.prepare).toBe("long");
    for (const item of [globe, plate]) {
      const source = sheet.calculated.itemSpells.find(row => row.item === item.name)!;
      const spell = source.spells.find(row => row.cost.kind === "perRest")!;
      const request = { kind: "castItem", rowId: source.rowId, name: spell.name,
        payment: { kind: "perRest", poolId: spell.poolId } };
      sheet = await made.run(sheet, { ...request, expected: sheet.revisions });
      await made.command({ ...request, expected: sheet.revisions }).expect(409);
      expect(sheet.calculated.pools.find(row => row.id === spell.poolId)?.current).toBe(0);
    }
    expect((await made.read()).play.wizards?.[0]).toMatchObject({ prepare: "long", cantrip: true });
    const gift = sheet.calculated.itemSpells.find(source => source.rowId === rowId)!.spells.find(spell => spell.cost.kind === "perRest")!;
    const activate = () => ({ kind: "castItem", rowId, name: gift.name, expected: sheet.revisions,
      payment: { kind: "perRest", poolId: gift.poolId } });
    for (const dawn of [false, true]) {
      sheet = await wearPlate(false);
      await made.run(sheet, { kind: "rest", rest: { kind: "long", completed: true, dawn } });
      sheet = await made.read();
      expect(sheet.inventory.items.find(row => row.rowId === rowId)?.copy?.attuned).toBe(true);
      expect(sheet.calculated.itemSpells.some(source => source.rowId === rowId)).toBe(false);
      expect(sheet.calculated.pools.some(pool => pool.id === gift.poolId)).toBe(false);
      await made.command(activate()).expect(409);
      sheet = await wearPlate(true);
      expect(sheet.calculated.pools.find(pool => pool.id === gift.poolId)?.current).toBe(dawn ? 1 : 0);
      if (!dawn) await made.command(activate()).expect(409);
    }
    await made.run(sheet, activate());
    expect((await made.read()).play.spent[gift.poolId!]).toBe(1);
  });

  test("a live Shield reaction reads current armor even if the build and play revisions still match", async () => {
    const made = await wizardWorld([]);
    const suit = await armor(made);
    const t = await reactionTable();
    const start = await t.sheet();
    const wizard = start.build.classes[0];
    wizard.origin = pcBuildOrigin(made.wizard);
    const ask = { ...made.asks(start, made.wizard), classId: wizard.id };
    await asToken(t.http.put(t.path("/build")), t.gm.token)
      .send({ expectedRevision: start.revisions.build, build: start.build, acquire: [ask] }).expect(200);
    const before = await t.sheet();
    const player = await t.join(t.mira);
    const wear = (equipped: boolean) => asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory?campaignId=${t.campaign.id}`), t.mira.token)
      .send({ items: [{ ...suit("Studded Leather Armor"), equipped }] }).expect(200);
    await wear(true);
    expect((await t.sheet()).calculated.untrainedArmor?.categories).toEqual(["light"]);
    const reaction = async () => t.use(player, { expected: { ...expected(before), reaction: reactionSeen(await t.stored(), LIN) } });
    expect((await reaction()).success).toBe(false);
    expect(await t.standing()).toMatchObject({ slots: 2, spent: false });
    expect((await t.sheet()).play).toEqual(before.play);
    await wear(false);
    expect((await reaction()).success).toBe(true);
    expect(await t.standing()).toMatchObject({ slots: 1, spent: true });
  });
});
