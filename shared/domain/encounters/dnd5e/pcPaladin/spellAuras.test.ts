import { describe, expect, test } from "vitest";
import type { PaladinAttack } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { auraFor } from "./aura.js";
import { armed, auraKnight as carrier, auraSpellLevels as levels, plan, step } from "./fixtures.testSupport.js";
import { paladinOf } from "./traits.js";

function payment(pc: PcSheet, name: keyof typeof levels) {
  return { spellId: name as PcSpellId, sourceId: pc.build.spellSources[0].id, payment: { kind: "slot", poolId: `slot:${levels[name]}` } } as const;
}
function cast(pc: PcSheet, name: keyof typeof levels) {
  return step(pc, { kind: "spellAura", cast: payment(pc, name) });
}

describe("Paladin spell emanations", () => {
  test("changing Cast or Swift Spells into an emanation never drops the chosen focus or its inventory revision", () => {
    const pc = step(carrier(20, "ancients"), { kind: "capstone", rule: "elder", mode: "activate" });
    const cast = payment(pc, "Aura of Life");
    const focus = "lost";
    expect(applyPcSheetCommand(pc, { kind: "cast", ...cast, expected: pc.revisions, artificer: { focus } }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(plan(pc, { kind: "swift", cast: { ...cast, artificer: { focus, revision: pc.inventory.revision + 1 } } }))
      .toMatchObject({ ok: false, issue: { reason: "stale" } });
  });

  test.each(Object.keys(levels) as (keyof typeof levels)[])("%s uses the same single payment, focus and action from either Cast route", name => {
    const pc = step(carrier(), { kind: "turn", step: "start" });
    const action = { kind: "spellAura", cast: payment(pc, name) } as const;
    expect(validatePcSheetCommand({ kind: "paladin", action, expected: { build: pc.revisions.build, play: pc.revisions.play } }).ok).toBe(true);
    const direct = applyPcSheetCommand(pc, { kind: "cast", ...action.cast, expected: pc.revisions });
    const panel = plan(pc, action);
    expect(direct).toEqual(panel);
    expect(direct).toMatchObject({ ok: true, change: { play: { spent: { [action.cast.payment.poolId]: 1 },
      paladin: { slotCast: true, turn: { action: name }, spells: [{ name, focus: true, rounds: levels[name] === 3 ? 10 : 100 }] } } } });
    expect(plan(step(pc, action), action).ok).toBe(false);
    expect(plan(pc, { ...action, swift: true }).ok).toBe(false);
  });

  test("Swift Spells starts one new emanation, even when another source already resists the damage", () => {
    const pc = step(carrier(20, "ancients"), { kind: "capstone", rule: "elder", mode: "activate" });
    const active = step(pc, { kind: "turn", step: "start" });
    const request = payment(active, "Aura of Life");
    const ordinary = plan(active, { kind: "swift", cast: request });
    const explicit = plan(active, { kind: "spellAura", cast: request, swift: true });
    expect(ordinary).toEqual(explicit);
    const cast = step(active, { kind: "swift", cast: request });
    expect(cast.play.paladin?.turn).toEqual({ "bonus action": "Aura of Life" });
    expect(cast.play.paladin?.spells).toMatchObject([{ name: "Aura of Life", focus: true }]);
    const owner = paladinOf(cast.build)!;
    const ally = { role: "ally", feet: 15, startsAtZero: true } as const;
    expect(auraFor(cast, owner, ally).filter(line => /necrotic/i.test(line))).toHaveLength(1);
    expect(auraFor(cast, owner, { ...ally, sameSpell: true }).join(" ")).not.toContain("regains");
  });

  test("a 30-foot spell can reach farther than Protection but does not cross Total Cover or reach an enemy", () => {
    const pc = cast(carrier(15), "Aura of Life");
    const owner = paladinOf(pc.build)!;
    const ally = { role: "ally", feet: 30, startsAtZero: true } as const;
    const result = auraFor(pc, owner, ally);
    expect(result.join(" ")).toMatch(/regains 1 HP/i);
    expect(result.join(" ")).not.toMatch(/saving throws/);
    expect(auraFor(pc, owner, { ...ally, feet: 31 })).toEqual([]);
    expect(auraFor(pc, owner, { ...ally, totalCover: true })).toEqual([]);
    expect(auraFor(pc, owner, { ...ally, role: "enemy" })).toEqual([]);
    expect(auraFor(pc, owner, { ...ally, startsAtZero: false }).join(" ")).not.toMatch(/regains 1 HP/);
    expect(pc.calculated.defenses.resist).toContainEqual({ value: "necrotic", sourceLabel: "Aura of Life" });
    const purity = cast(pc, "Aura of Purity");
    expect(purity.play.paladin?.spells).toHaveLength(1);
    expect(purity.calculated.defenses.resist).not.toContainEqual({ value: "necrotic", sourceLabel: "Aura of Life" });
    expect(purity.calculated.defenses.resist).toContainEqual({ value: "poison", sourceLabel: "Aura of Purity" });
    expect(step(purity, { kind: "endSpell", index: 0 }).calculated.defenses.resist).not.toContainEqual({ value: "poison", sourceLabel: "Aura of Purity" });
  });

  test("a restart replaces the one aura, and a failed concentration save removes the active benefit", () => {
    const twice = cast(cast(carrier(), "Circle of Power"), "Circle of Power");
    expect(twice.play.paladin?.spells).toHaveLength(1);
    const ally = { role: "ally", feet: 10, savedForHalf: true } as const;
    expect(auraFor(twice, paladinOf(twice.build)!, ally).filter(row => row.includes("Circle of Power"))).toHaveLength(1);
    expect(auraFor(twice, paladinOf(twice.build)!, ally).join(" ")).toMatch(/no damage/i);
    const damage = applyPcSheetCommand(twice, { kind: "damage", amount: 2, expected: twice.revisions });
    if (!damage.ok || !damage.change.play) throw new Error("The damage must ask for a save.");
    const failed = step({ ...twice, play: damage.change.play, revisions: damage.revisions }, { kind: "focusSave", total: 9 });
    expect(auraFor(failed, paladinOf(failed.build)!, ally).join(" ")).not.toMatch(/Circle of Power/);
  });

  test("Crusader's Mantle adds critical dice once and includes unarmed and ranged hits", () => {
    const pc = armed(cast(carrier(), "Crusader's Mantle"), "Longsword");
    const attack: PaladinAttack = { kind: "attack", weapon: "weapon:longsword", grip: "one", mode: "normal",
      target: { name: "Ogre", feet: 5 }, result: "critical", dice: [3, 4], mantleRoll: 8, revision: 0 };
    expect(step(pc, attack).play.paladin?.last?.lines.join(" ")).toContain("Crusader's Mantle · 8 radiant");
    expect(plan(pc, { ...attack, mantleRoll: 9 }).ok).toBe(false);
    expect(plan(pc, { ...attack, result: "miss", dice: [] }).ok).toBe(false);
    for (const hit of ["unarmed", "ranged"] as const) {
      const result = step(pc, { kind: "strike", hit, foe: "creature", target: "Ogre", critical: true });
      expect(result.play.paladin?.last?.lines.join(" ")).toContain("Crusader's Mantle · 2d4 radiant");
    }
  });
});
