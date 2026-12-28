import { describe, expect, test } from "vitest";
import type { PaladinAttack, WarcraftAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { resolveDamage } from "../combat/damageResolution.js";
import { DAMAGE_TYPES } from "../entityValidation.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { attackWeapons } from "./armory.js";
import { attackStats } from "./attack.js";
import { PALADIN_AURA_NOTE, paladinDefenseSummary } from "./aura.js";
import { armed, knight, plan, step, warcraft } from "./fixtures.testSupport.js";
import { paladinOf } from "./traits.js";
import { WARCRAFT_SPELLS, warcraftSpell } from "./warcraft.js";

const start = { kind: "turn", step: "start" } as const;
const end = { kind: "turn", step: "end" } as const;
const payment = (pc: PcSheet, name: keyof typeof WARCRAFT_SPELLS) => ({
  sourceId: pc.build.spellSources[0].id, spellId: name as PcSpellId, payment: { kind: "slot", poolId: `slot:${WARCRAFT_SPELLS[name]}` },
} as const);

function review(sheet: PcSheet, damageType: string) {
  const { resist, immune } = sheet.calculated.defenses;
  return { targetId: 1, mode: "rolled", share: "full", portions: [{ damageType, amount: 15 }],
    defenses: [
      ...resist.map(row => ({ kind: "resistance" as const, damageType: row.value, conditionNote: row.note })),
      ...immune.map(row => ({ kind: "immunity" as const, damageType: row.value, conditionNote: row.note })),
    ] } as const;
}

describe("World of Warcraft Paladin spells", () => {
  test("display labels never require a ruling on an unconditional defense, including the triggering hit", () => {
    const pc = warcraft("devotion");
    const shielded = step(pc, { kind: "divineShield", cast: payment(pc, "Divine Shield"), incoming: 15 });
    const expired = step(shielded, start);
    const invincible = step(knight(20, "conquest"), { kind: "capstone", rule: "invincible", mode: "activate" });
    for (const type of DAMAGE_TYPES) {
      expect(resolveDamage(review(shielded, type))).toEqual({ targetId: 1, status: "zero" });
      expect(resolveDamage(review(expired, type))).toMatchObject({ status: "damage", amount: 15 });
      expect(resolveDamage(review(invincible, type))).toMatchObject({ status: "damage", amount: 7 });
    }
    const genie = step(knight(7, "genies"), { kind: "element", element: "cold" });
    const escaped = projectPcSheet({ ...genie, inventory: [], play: { ...genie.play,
      paladin: { ...genie.play.paladin!, effects: { djinni: { rounds: 2 } } } } });
    for (const type of ["bludgeoning", "piercing", "slashing", "cold"]) {
      expect(resolveDamage(review(escaped, type))).toMatchObject({ status: "damage", amount: 7 });
    }
    const ancients = knight(7, "ancients");
    ancients.entity.resistances = [{ damageType: "psychic", conditionNote: PALADIN_AURA_NOTE }];
    const awake = projectPcSheet({ ...ancients, inventory: [] });
    expect(resolveDamage(review(awake, "psychic"))).toMatchObject({ status: "damage", amount: 7 });
    const stunned = knight(7, "ancients", ["Stunned"]);
    stunned.entity.resistances = ancients.entity.resistances;
    expect(resolveDamage(review(projectPcSheet({ ...stunned, inventory: [] }), "psychic"))).toMatchObject({ status: "damage", amount: 15 });
    const exalted = step(knight(20, "crown"), { kind: "capstone", rule: "exalted", mode: "activate" });
    for (const active of [exalted, knight(20, "redemption")]) {
      expect(resolveDamage(review(active, "piercing"))).toMatchObject({ status: "pending", questions: [{ damageType: "piercing" }] });
    }
  });

  test("Consecration replaces concentration, checks turn start, reach and cover, and never spends a second slot", () => {
    const pc = step(warcraft(), start);
    pc.play.paladin!.spells = [{ name: "Aura of Vitality", rounds: 6, detail: "", focus: true }];
    const cast = { kind: "consecrate", cast: payment(pc, "Consecration") } as const;
    expect(plan(pc, { ...cast, swift: true }).ok).toBe(false);
    expect(validatePcSheetCommand({ kind: "paladin", action: cast, expected: { build: 1, play: 1 } }).ok).toBe(true);
    const active = step(pc, cast);
    expect(active.play.paladin?.spells).toMatchObject([{ name: "Consecration", rounds: 10, focus: true }]);
    expect(active.play.paladin?.turn?.action).toBe("Consecration");
    const between = step(active, end);
    const action = { kind: "consecration", target: { name: "Imp", feet: 15 }, start: true, covered: false, rolled: 8 } as const;
    expect(plan(between, { ...action, start: false }).ok).toBe(false);
    expect(plan(between, { ...action, covered: true }).ok).toBe(false);
    expect(plan(between, { ...action, target: { ...action.target, feet: 16 } }).ok).toBe(false);
    const paid = step(between, action);
    expect(paid.play.paladin?.last?.lines).toEqual(["Imp · 8 radiant damage"]);
    expect(paid.play.spent).toEqual({ "slot:2": 1 });
    expect(plan(step(paid, { kind: "endSpell", index: 0 }), action).ok).toBe(false);
  });

  test("Divine Shield prevents the triggering hit and every typed damage while present, and restores armor slowdown at next turn start", () => {
    const base = warcraft("conquest");
    const heavy = projectPcSheet({ ...base, currentHp: 40, inventory: [
      { rowId: "heavy", name: "Plate", quantity: 1, equipped: true, rules: { category: "heavy armor", strength: 18 } },
    ] });
    expect(heavy.calculated.speeds.walk).toBe(20);
    const empowered = step(heavy, { kind: "capstone", rule: "invincible", mode: "activate" });
    const pc = step(empowered, start);
    const action = { kind: "divineShield", cast: payment(pc, "Divine Shield"), incoming: 51 } as const;
    expect(plan(pc, { ...action, incoming: 0 }).ok).toBe(false);
    const shielded = step(pc, action);
    expect(shielded.vitals.currentHp).toBe(40);
    expect(shielded.calculated.speeds.walk).toBe(30);
    expect(shielded.play.paladin?.turn?.reaction).toBe("Divine Shield");
    expect(shielded.calculated.defenses.immune).toHaveLength(13);
    expect(paladinDefenseSummary([...shielded.calculated.defenses.immune, { value: "fire", item: "Ring", rowId: "ring" }]))
      .toEqual([{ value: "fire", item: "Ring", rowId: "ring" }, { value: "All damage", sourceLabel: "Divine Shield" }]);
    expect(shielded.calculated.defenses.resist).toHaveLength(13);
    const roll = review(shielded, "fire");
    expect(resolveDamage(roll)).toMatchObject({ status: "pending", questions: [{ damageType: "fire" }] });
    expect(resolveDamage({ ...roll, rulings: [{ damageType: "fire", outcome: "immunity" }] })).toEqual({ targetId: 1, status: "zero" });
    expect(resolveDamage({ ...roll, finalAmount: 5 })).toEqual({ targetId: 1, status: "damage", amount: 5 });
    const damage = (sheet: PcSheet) => applyPcSheetCommand(sheet, { kind: "damage", expected: sheet.revisions, amount: 12 });
    const between = step(shielded, end);
    expect(damage(between).ok).toBe(false);
    const expired = step(between, start);
    expect(expired.calculated.speeds.walk).toBe(20);
    expect(expired.calculated.defenses.immune).toHaveLength(0);
    expect(damage(expired)).toMatchObject({ ok: true, change: { currentHp: 28 } });
    expect(pc.play.spent["slot:4"]).toBeUndefined();
  });

  test("Guided Prayer needs the trigger and Bloodied, adds Lightbringer and spends Advantage even on a miss", () => {
    const pc = step(armed(warcraft(), "Spear"), start);
    const prayer = { kind: "guidedPrayer", cast: payment(pc, "Guided Prayer"), triggered: true, rolled: 14, light: 3 } as const;
    const well = projectPcSheet({ ...pc, inventory: [], currentHp: 31 });
    expect(plan(well, prayer).ok).toBe(false);
    expect(plan(pc, { ...prayer, triggered: false }).ok).toBe(false);
    expect(plan(pc, { ...prayer, light: undefined }).ok).toBe(false);
    const healed = step(pc, prayer);
    expect(healed.vitals.currentHp).toBe(44);
    const next = step(step(healed, end), start);
    const paladin = paladinOf(next.build)!;
    const weapon = attackWeapons(next, paladin).find(row => row.id === "weapon:spear")!;
    const action: PaladinAttack = { kind: "attack", target: { name: "Ogre", feet: 5 }, mode: "normal", grip: "one", weapon: weapon.id, result: "miss", dice: [], revision: 0 };
    expect(attackStats({ sheet: next, paladin, state: next.play.paladin! }, weapon, action).advantage).toContain("Guided Prayer");
    const attack = step(next, action);
    expect(attack.play.paladin?.spells).toEqual([]);
    expect(step(next, end).play.paladin?.spells).toEqual([]);
    expect(next.play.spent).toEqual({ "slot:3": 1 });
  });

  test("a similar name without the correct source and link never activates a Warcraft effect", () => {
    const pc = warcraft();
    const row = pc.calculated.spells.find(spell => spell.name === "Divine Shield")!;
    expect(warcraftSpell({ ...row, source: "custom" })).toBeUndefined();
    expect(warcraftSpell({ ...row, spellId: undefined })).toBeUndefined();
    const action: WarcraftAction = { kind: "divineShield", cast: payment(pc, "Divine Shield"), incoming: 5 };
    const result = applyPcSheetCommand(pc, { kind: "paladin", action, expected: pc.revisions }, { paladinPrintingAvailable: false });
    expect(result.ok).toBe(false);
    expect(pc.play.spent).toEqual({});
  });
});
