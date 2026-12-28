import { describe, expect, test } from "vitest";
import type { PcArmorId, PcCastingPayment, PcInventoryRow, PcPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcArmorCastingIssue, pcArmorDisadvantage } from "./pcArmorTraining.js";
import { pcCastingFixture } from "./pcCastingFixtures.testSupport.js";
import { applyPcSheetCommand, calculatePcSheetPreview, previewPcSheetCommand } from "./pcResources.js";
import { PC_NO_SHIELD_MARK } from "./pcVitals.js";

const armor: PcInventoryRow = { rowId: "suit", name: "Armor", quantity: 1, equipped: true, rules: { category: "light armor" } };

function wizard(key: Parameters<typeof pcCastingFixture>[0] = "gnome") {
  const sheet = pcCastingFixture(key);
  Object.assign(sheet.build.classes[0].origin, { book: "XPHB", catalogRevision: 1, applied: [PC_NO_SHIELD_MARK] });
  return sheet;
}
function cast(sheet: PcSheet, payment: PcCastingPayment): PcSheetCommand {
  const { sourceId, id: spellId } = sheet.calculated.spells[0];
  const { build, play } = sheet.revisions;
  return { kind: "cast", expected: { build, play }, sourceId, spellId, payment };
}

describe("2024 armor training", () => {
  test("all spell payments are refused against the effective armor, even with a stale clear preview", () => {
    for (const [key, payment] of [
      ["gnome", { kind: "ritual" }], ["gnome", { kind: "slot", poolId: "slot:1" }],
      ["gnome", undefined], ["rote", { kind: "atWill" }], ["fates", { kind: "slot", poolId: "pact:caster" as PcPoolId }],
    ] as const) {
      const sheet = wizard(key);
      const command = cast(sheet, payment ?? { kind: "freeUse", poolId: sheet.build.pools[0].id });
      expect(applyPcSheetCommand(sheet, command).ok).toBe(true);
      sheet.inventory.items = [armor];
      const before = structuredClone(sheet);
      for (const plan of [applyPcSheetCommand, previewPcSheetCommand]) {
        expect(plan(sheet, command)).toMatchObject({ ok: false, issue: { reason: "eligibility", message: expect.stringContaining("light armor") } });
      }
      expect(sheet).toEqual(before);
      sheet.inventory.items[0] = { ...armor, equipped: false };
      expect(previewPcSheetCommand(sheet, command).ok).toBe(true);
    }
  });

  test("only Strength and Dexterity D20 Tests have Disadvantage and retain their numerical bonuses", () => {
    const sheet = wizard();
    sheet.inventory.items = [armor];
    const worn = calculatePcSheetPreview(sheet);
    expect(worn.untrainedArmor?.categories).toEqual(["light"]);
    expect(pcArmorCastingIssue(worn)).toContain("Disadvantage");
    expect(worn.skills).toEqual(sheet.calculated.skills);
    expect(worn.saves).toEqual(sheet.calculated.saves);
    expect(worn.initiative).toEqual(sheet.calculated.initiative);
    for (const ability of ["str", "dex", "con", "int", "wis", "cha"] as const) {
      expect(pcArmorDisadvantage(worn, ability)).toBe(["str", "dex"].includes(ability));
    }
  });

  test("category grants add across classes and feats, an item-specific grant never trains another suit", () => {
    const sheet = wizard();
    sheet.build.classes.push({ ...structuredClone(sheet.build.classes[0]), id: "other" as PcSheet["build"]["classes"][number]["id"],
      origin: { name: "Fighter", catalogId: 11, catalogRevision: 1, book: "XPHB", choices: [] } });
    sheet.build.training.armor = ["Light", "Medium armor", "Shield"];
    const heavy = { ...armor, rowId: "chain", rules: { category: "heavy armor" as const } };
    const other = { ...heavy, rowId: "other", rules: { ...heavy.rules, armorTraining: true as const } };
    sheet.inventory.items = [armor, { ...armor, rowId: "hide", rules: { category: "medium armor" } }, other];
    expect(calculatePcSheetPreview(sheet).untrainedArmor).toBeUndefined();
    sheet.inventory.items.push(heavy);
    expect(calculatePcSheetPreview(sheet).untrainedArmor?.categories).toEqual(["heavy"]);
    sheet.build.training.armor.push("Heavy");
    expect(calculatePcSheetPreview(sheet).untrainedArmor).toBeUndefined();
  });

  test("a Shield on a selected armor option counts as held but gives no AC without training", () => {
    const sheet = wizard();
    const id = "shield" as PcArmorId;
    sheet.build.armor = { selectedId: id, manual: null, options: [{ id, label: "Shield", base: 10, ability: "dex", shieldBonus: 2 }] };
    const without = calculatePcSheetPreview(sheet);
    expect(without.untrainedArmor).toBeUndefined();
    expect(without.ac).toMatchObject({ total: 12, untrainedShield: true, options: [{ total: 12 }] });
    sheet.build.training.armor = ["Shield"];
    const withTraining = calculatePcSheetPreview(sheet);
    expect(withTraining.ac.total).toBe(14);
    expect(withTraining.ac.untrainedShield).toBeUndefined();
  });

  test("an equipped Shield alone, historical or unrecorded builds and free-text AC stay out of the restriction", () => {
    const sheet = wizard();
    sheet.inventory.items = [{ ...armor, rules: { category: "shield" } }];
    const issue = () => calculatePcSheetPreview(sheet).untrainedArmor;
    expect(issue()).toBeUndefined();
    sheet.inventory.items = [armor];
    const origin = sheet.build.classes[0].origin;
    origin.book = "PHB";
    expect(issue()).toBeUndefined();
    origin.book = "XPHB";
    delete origin.applied;
    expect(issue()).toBeUndefined();
    origin.applied = [PC_NO_SHIELD_MARK];
    delete origin.catalogRevision;
    expect(issue()).toBeUndefined();
    origin.catalogRevision = 1;
    sheet.inventory.items = [];
    const id = "suit" as PcArmorId;
    sheet.build.armor.options = [{ id, label: "Traveling clothes", base: 18 }];
    sheet.build.armor.selectedId = id;
    expect(issue()).toBeUndefined();
    sheet.build.armor.options[0].label = "Plate Armor";
    expect(issue()?.categories).toEqual(["heavy"]);
  });
});
