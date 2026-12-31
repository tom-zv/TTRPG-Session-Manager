import { describe, expect, test } from "vitest";
import type { PaladinAction, SteedType } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { knight, plan, step } from "./fixtures.testSupport.js";

function summon(pc: PcSheet, type: SteedType, level?: number): Extract<PaladinAction, { kind: "summon" }> {
  const spell = pc.calculated.spells.find(row => row.name === "Find Steed")!;
  return { kind: "summon", form: "Elk", type,
    cast: { sourceId: spell.sourceId, spellId: spell.id, payment: level
      ? { kind: "slot", poolId: `slot:${level}` } : { kind: "freeUse", poolId: spell.rights!.poolId! } } };
}

describe("Find Steed", () => {
  test("only Death Knights can call an Undead steed, and it goes with its rider", () => {
    const pc = knight(14, "ebon");
    const call = summon(pc, "Undead");
    expect(plan(knight(14), call).ok).toBe(false);
    const fresh = step(pc, call);
    expect(fresh.play.paladin?.steed).toMatchObject({ type: "Undead", rank: 2, hp: 25 });
    expect(step(fresh, { kind: "riderDied" }).play.paladin?.steed).toBeUndefined();
  });

  test("one real payment sets level, only one mount remains and a failed replacement preserves the mount", () => {
    const pc = knight(17);
    const paid = step(pc, summon(pc, "Celestial"));
    expect(paid.play.paladin?.steed).toMatchObject({ rank: 2, hp: 25 });
    expect(plan(paid, summon(paid, "Fey")).ok).toBe(false);
    const replaced = step(paid, summon(paid, "Fey", 4));
    expect(replaced.play.spent["slot:4"]).toBe(1);
    expect(replaced.play.paladin?.steed).toMatchObject({ type: "Fey", rank: 4, hp: 45, used: false });
    const zero = step(replaced, { kind: "steedHp", amount: 45, change: "damage" });
    expect(zero.play.paladin?.steed).toBeUndefined();
  });

  test("Hit Dice cap at the maximum, and only a Long Rest gives HP, dice and the bonus action back", () => {
    const pc = knight(5);
    const ally = step(pc, summon(pc, "Celestial"));
    const hurt = step(ally, { kind: "steedHp", amount: 15, change: "damage" });
    const rested = step(hurt, { kind: "steedHp", amount: 5, change: "die" });
    expect(rested.play.paladin?.steed).toMatchObject({ hp: 17, diceSpent: 1 });
    const used = step(rested, { kind: "steedCounter", counter: "ability", change: "spend" });
    for (const kind of ["short", "long"] as const) {
      const result = applyPcSheetCommand(used, { kind: "rest", rest: { kind, completed: true }, expected: used.revisions });
      if (!result.ok) throw new Error(JSON.stringify(result.issue));
      expect(result.change.play?.paladin?.steed ?? used.play.paladin?.steed)
        .toMatchObject(kind === "long" ? { hp: 25, used: false, diceSpent: 0 } : { hp: 17, used: true, diceSpent: 1 });
    }
  });

  test("counter corrections cost nothing and stay within their limits", () => {
    const pc = knight(5);
    const ability = { kind: "steedCounter", counter: "ability", change: "restore" } satisfies PaladinAction;
    const die = { ...ability, counter: "hitDie" } satisfies PaladinAction;
    expect(plan(pc, ability).ok).toBe(false);
    const fresh = step(pc, summon(pc, "Fey"));
    expect(plan(fresh, ability).ok).toBe(false);
    expect(plan(fresh, die).ok).toBe(false);
    const spent = step(fresh, { ...ability, change: "spend" });
    expect(plan(spent, { ...ability, change: "spend" }).ok).toBe(false);
    const spend = { ...die, change: "spend" } satisfies PaladinAction;
    const empty = step(step(spent, spend), spend);
    expect(plan(empty, spend).ok).toBe(false);
    const restored = step(step(empty, ability), die);
    expect(restored.play.paladin?.steed).toMatchObject({ hp: 25, used: false, diceSpent: 1 });
    expect(restored.play.spent).toEqual(fresh.play.spent);
  });
});
