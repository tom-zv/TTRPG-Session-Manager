import { describe, expect, test } from "vitest";
import type { PaladinRestoration } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSheetContext, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { plan, restorer, step } from "./fixtures.testSupport.js";
import { healingSelf } from "./healing.js";
import { diamondDust, restorationChoices } from "./restoration.js";

const table = { kind: "table", valueGp: 100, consumed: true } as const;
const target = { kind: "other", name: "Rae", feet: 5, bloodied: false } as const;
function restore(sheet: PcSheet, greater = false): PaladinRestoration {
  const spellId = (greater ? "Greater Restoration" : "Lesser Restoration") as PcSpellId;
  const poolId = greater ? "slot:5" : "slot:2";
  const cast = { spellId, sourceId: sheet.build.spellSources[0].id, payment: { kind: "slot", poolId } } as const;
  const self = healingSelf(sheet);
  return greater ? { kind: "restore", cast, target: self, effect: "Exhaustion", dust: table }
    : { kind: "restore", cast, target: self, effect: "Poisoned", conditionId: sheet.vitals.conditions[0]?.id };
}

describe("Restoration spells from Paladin sources", () => {
  test("Lesser ends just the chosen condition instance, checks touch and uses one bonus action", () => {
    const pc = step(restorer(), { kind: "turn", step: "start" });
    const lesser = restore(pc);
    expect(validatePcSheetCommand({ kind: "paladin", action: lesser, expected: pc.revisions }).ok).toBe(true);
    expect(plan(pc, { ...lesser, conditionId: undefined }).ok).toBe(false);
    expect(plan(pc, { ...lesser, effect: "Charmed" }).ok).toBe(false);
    expect(plan(pc, { ...lesser, swift: true }).ok).toBe(false);
    expect(plan(pc, { ...lesser, dust: table }).ok).toBe(false);
    const paid = step(pc, lesser);
    expect(paid.vitals.conditions).toEqual(pc.vitals.conditions.slice(1));
    expect(paid.play.spent["slot:2"]).toBe(1);
    expect(paid.play.paladin?.turn).toEqual({ "bonus action": "Lesser Restoration" });
    const other = { ...lesser, conditionId: undefined, effect: "Paralyzed", target } as const;
    expect(step(pc, other).vitals.conditions).toEqual(pc.vitals.conditions);
    expect(plan(pc, { ...other, target: { ...target, feet: 6 } }).ok).toBe(false);
    expect(plan(restorer(["Paralyzed"]), { ...other, target: { kind: "self" }, conditionId: lesser.conditionId }).ok).toBe(false);
  });

  test("Greater removes one Exhaustion level or one named reduction, never a base score or the wrong effect", () => {
    const pc = step(restorer(), { kind: "turn", step: "start" });
    const greater = restore(pc, true);
    const paid = step(pc, greater);
    expect(paid.play.paladin?.turn).toEqual({ action: "Greater Restoration" });
    expect(paid.vitals.exhaustion).toBe(1);
    expect(paid.play.spent["slot:5"]).toBe(1);
    expect(paid.vitals.conditions).toEqual(pc.vitals.conditions);
    expect(plan(pc, { ...greater, dust: undefined }).ok).toBe(false);
    expect(plan(pc, { ...greater, dust: { ...table, valueGp: 99 } }).ok).toBe(false);
    expect(plan(pc, { ...greater, effect: "Strength" }).ok).toBe(false);
    expect(plan(pc, { ...greater, effect: "Poisoned", target }).ok).toBe(false);
    expect(plan(pc, { ...greater, effect: "Charmed", conditionId: pc.vitals.conditions[2].id }).ok).toBe(true);
    const active = step(step(pc, { kind: "capstone", rule: "elder", mode: "activate" }), { kind: "turn", step: "start" });
    const swift = step(active, { ...greater, swift: true, effect: "Strength", source: "Shadow" });
    expect(swift.play.paladin?.turn).toEqual({ "bonus action": "Greater Restoration" });
    expect(swift.build).toEqual(active.build);
    expect(swift.vitals.exhaustion).toBe(2);
  });

  test("a recorded reduction clears from Play without touching either the ability or the HP ledger", () => {
    const sheet = restorer(["Strength reduction", "Curse", "Hit Point maximum reduction"]);
    const action = restore(sheet, true);
    for (const [index, effect] of (["Strength", "Curse", "Hit Point maximum"] as const).entries()) {
      const conditionId = sheet.vitals.conditions[index].id;
      const after = step(sheet, { ...action, effect, conditionId });
      expect(after.vitals.conditions).toEqual(sheet.vitals.conditions.filter(row => row.id !== conditionId));
      expect(after.build).toEqual(sheet.build);
      expect(after.vitals.maxHp).toBe(sheet.vitals.maxHp);
    }
  });

  test("loose diamond dust uses a real per-unit value and never treats a named item or arbitrary notes as money", () => {
    const row = { rowId: "dust", name: "Diamond dust", quantity: 2 };
    expect(diamondDust({ ...row, notes: "50 GP each" })).toMatchObject({ amount: 2, enough: true });
    expect(diamondDust({ ...row, name: "Diamond Dust (49 gp)" })).toMatchObject({ amount: 3, enough: false });
    for (const notes of ["100", "100 GP for 3 units", "-100 GP", "0 GP", "worth 100 GP before the robbery"]) {
      expect(diamondDust({ ...row, notes })).toBeUndefined();
    }
    expect(diamondDust({ ...row, itemId: 3, notes: "100 GP" })).toBeUndefined();
    expect(diamondDust({ ...row, equipped: true, notes: "100 GP" })).toBeUndefined();
    expect(diamondDust({ ...row, name: "Diamond Dust -100 GP" })).toBeUndefined();
  });

  test("only a stable stack and cursed copy can be changed in the same transaction as the slot", () => {
    const pc = restorer();
    const revision = pc.inventory.revision;
    const dust = { kind: "carried", rowId: "dust", revision } as const;
    const attunement = { rowId: "ring", revision, cursed: true } as const;
    const action = { ...restore(pc, true), effect: "Curse", dust, attunement } as const;
    const command = { kind: "paladin", action, expected: pc.revisions };
    expect(validatePcSheetCommand(command).ok).toBe(true);
    expect(validatePcSheetCommand({ ...command, action: { ...action, dust: { ...dust, valueGp: 100 } } }).ok).toBe(false);
    expect(validatePcSheetCommand({ ...command, action: { ...action, dust: { ...table, valueGp: 99 } } }).ok).toBe(false);
    expect(plan(pc, { ...action, target }).ok).toBe(false);
    expect(plan(pc, { ...action, dust: { ...dust, revision: revision + 1 } }).ok).toBe(false);
    expect(plan(pc, { ...action, attunement: { ...attunement, revision: revision + 1 } }).ok).toBe(false);
    expect(plan(pc, { ...action, attunement: { ...attunement, rowId: "dust" } }).ok).toBe(false);
    expect(plan(pc, action)).toMatchObject({ ok: true, change: { play: { spent: { "slot:5": 1 } }, items: [
      { rowId: "dust", quantity: 1 }, { rowId: "ring", copy: { charges: { max: 3, current: 1 } } },
    ] }, revisions: { inventory: revision + 1 } });
    const result = plan(pc, action);
    if (!result.ok) throw new Error("Expected the cost and curse to resolve.");
    expect(result.change.items?.[1].copy?.attuned).toBeUndefined();
    expect(pc.inventory.items[1].copy?.attuned).toBe(true);
    pc.inventory.items[0].quantity = 3;
    expect(plan(pc, action).ok).toBe(false);
    expect(pc.play.spent["slot:5"]).toBeUndefined();
  });

  test("the board owns lasting and temporary conditions, and only a fresh self target spends a slot", () => {
    const sheet = restorer();
    const authority: PcSheetContext["authority"] = {
      kind: "live", encounterId: 2, instanceId: 3, operationVersion: 45, vitals: { ...sheet.vitals, currentHp: 9, conditions: [] },
      combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false,
        conditions: [{ name: "Poisoned", duration: 3, startedOnRound: 1 }] },
    };
    const context = { ...sheet.context, authority, capabilities: { ...sheet.context.capabilities, liveActions: true } };
    const pc = projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context });
    expect(restorationChoices(pc, healingSelf(pc), false)).toEqual([{ effect: "Poisoned", title: "Poisoned" }]);
    const action = restore(pc);
    const paid = step(pc, action);
    expect(paid.vitals).toEqual(authority.vitals);
    expect(paid.play.conditions).toEqual(sheet.play.conditions);
    expect(paid.play.spent["slot:2"]).toBe(1);
    expect(plan(pc, { ...action, target: { kind: "self" } }).ok).toBe(false);
    const stale = projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context: {
      ...context, authority: { ...authority, vitals: { ...authority.vitals, currentHp: 5 } },
    } });
    expect(plan(stale, action)).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    const exhausted = step(pc, restore(pc, true));
    expect(exhausted.vitals.exhaustion).toBe(2);
    expect(exhausted.play.exhaustion).toBe(2);
  });
});
