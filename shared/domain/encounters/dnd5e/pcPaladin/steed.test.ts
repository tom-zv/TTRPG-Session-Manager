import { describe, expect, test } from "vitest";
import type { PaladinAction, SteedType } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { HANDS, knight, plan, step } from "./fixtures.testSupport.js";

function summon(pc: PcSheet, type: SteedType, level?: number): Extract<PaladinAction, { kind: "summon" }> {
  const spell = pc.calculated.spells.find(row => row.name === "Find Steed")!;
  return { kind: "summon", form: "Elk", type, feet: 30, unoccupied: true,
    cast: { sourceId: spell.sourceId, spellId: spell.id, payment: level
      ? { kind: "slot", poolId: `slot:${level}` } : { kind: "freeUse", poolId: spell.rights!.poolId! } } };
}

describe("Find Steed", () => {
  test("only Death Knights can call an Undead steed and Ghostly Stride charges both mounted participants once", () => {
    const pc = knight(14, "ebon");
    const call = summon(pc, "Undead");
    expect(plan(knight(14), call).ok).toBe(false);
    const fresh = step(pc, call);
    const slammed = step(fresh, { kind: "steedAction", action: "Slam", feet: 5 });
    expect(slammed.play.paladin?.last?.lines.join(" ")).toContain("necrotic");
    const mounted = step(slammed, { kind: "mount", riding: true, feet: 5 });
    const stride = { kind: "ghostlyStride", inside: { rider: 7, mount: 10 } } as const;
    expect(plan(mounted, { kind: "ghostlyStride", inside: { mount: 10 } }).ok).toBe(false);
    const after = step(mounted, stride);
    expect(after.vitals.currentHp).toBe(17);
    expect(after.play.paladin?.steed).toMatchObject({ used: true, hp: 15 });
    expect(plan(after, stride).ok).toBe(false);
    const healed = step(after, { kind: "deathCoil", target: { kind: "steed", feet: 0 }, visible: true, roll: 4,
      dice: 1, result: "healed", undead: true });
    expect(healed.play.paladin?.steed?.hp).toBe(25);
    const fey = step(pc, summon(pc, "Fey"));
    expect(plan(fey, { kind: "deathCoil", target: { kind: "steed", feet: 0 }, visible: true, roll: 4,
      dice: 1, result: "healed", undead: true }).ok).toBe(false);
  });

  test("one real payment sets level, only one mount remains and a failed replacement preserves both mount and slot", () => {
    const pc = knight(17);
    const paid = step(pc, summon(pc, "Celestial"));
    expect(paid.play.paladin?.steed).toMatchObject({ rank: 2, hp: 25 });
    expect(plan(paid, summon(paid, "Fey")).ok).toBe(false);
    expect(plan(paid, { ...summon(paid, "Fey", 4), feet: 31 }).ok).toBe(false);
    expect(paid.play.spent["slot:4"]).toBeUndefined();
    const replaced = step(paid, summon(paid, "Fey", 4));
    expect(replaced.play.spent["slot:4"]).toBe(1);
    expect(replaced.play.paladin?.steed).toMatchObject({ type: "Fey", rank: 4, hp: 45, used: false });
    const zero = step(replaced, { kind: "steedHp", amount: 45, change: "damage" });
    expect(zero.play.paladin?.steed).toBeUndefined();
    expect(plan(zero, { kind: "step", feet: 10, unoccupied: true }).ok).toBe(false);
  });

  test("Life Bond and Hit Dice cap at maximum. Healing Touch is separate from Lay on Hands and refreshes only on a long rest", () => {
    const pc = knight(5);
    const ally = step(pc, summon(pc, "Celestial"));
    const hurt = step(ally, { kind: "steedHp", amount: 15, change: "damage" });
    const rested = step(hurt, { kind: "steedHp", amount: 5, change: "die" });
    expect(rested.play.paladin?.steed).toMatchObject({ hp: 17, diceSpent: 1 });
    expect(plan(rested, { kind: "bond", restored: 9, rank: 1, feet: 6 }).ok).toBe(false);
    const bonded = step(rested, { kind: "bond", restored: 9, rank: 1, feet: 5 });
    expect(bonded.play.paladin?.steed?.hp).toBe(25);
    const touch: PaladinAction = { kind: "touch", target: { kind: "self" }, feet: 5, rolled: 9 };
    const healed = step(bonded, touch);
    expect(healed.vitals.currentHp).toBe(pc.vitals.currentHp + 11);
    expect(healed.play.spent).toEqual(ally.play.spent);
    expect(plan(healed, touch).ok).toBe(false);
    for (const kind of ["short", "long"] as const) {
      const result = applyPcSheetCommand(healed, { kind: "rest", rest: { kind, completed: true }, expected: healed.revisions });
      if (!result.ok) throw new Error(JSON.stringify(result.issue));
      const after = projectPcSheet({ ...healed, inventory: [], play: result.change.play, revisions: result.revisions, currentHp: 20 });
      expect(plan(after, touch).ok).toBe(kind === "long");
    }
  });

  test("a Celestial heals itself, its rider or a named creature independently and cannot consume a charge on a refused touch", () => {
    const pc = knight(5);
    const fresh = step(pc, summon(pc, "Celestial"));
    const target = { kind: "steed", feet: 0 } as const;
    const touch = { kind: "touch", target, feet: 0, rolled: 11 } satisfies PaladinAction;
    expect(plan(fresh, touch).ok).toBe(false);
    const hurt = step(fresh, { kind: "steedHp", change: "damage", amount: 8 });
    expect(plan(hurt, { ...touch, target: { ...target, feet: 6 } }).ok).toBe(false);
    expect(hurt.play.paladin?.steed?.used).toBe(false);
    const healed = step(hurt, touch);
    expect(healed.play.paladin?.steed).toMatchObject({ hp: 25, used: true });
    expect(healed.vitals.currentHp).toBe(pc.vitals.currentHp);
    expect(healed.play.paladin?.last?.lines).toContain("Elk · +8 HP · 25 / 25 HP");
    expect(plan(healed, { ...touch, target: { kind: "self" } }).ok).toBe(false);
    const other = step(hurt, { ...touch, target: { kind: "other", name: "Elk", bloodied: true, feet: 5 }, feet: 5 });
    expect(other.play.paladin?.steed).toMatchObject({ hp: 17, used: true });
    expect(other.vitals.currentHp).toBe(pc.vitals.currentHp);
    expect(other.play.paladin?.last?.lines).toContain("Apply this to the recipient.");
  });

  test("a steed in reach receives Lay on Hands with its own missing HP, Lightbringer and no Life Bond", () => {
    const pc = knight(14, "holy");
    const action = { kind: "hands", target: { kind: "steed", feet: 5 }, hp: 13, light: 5, remove: [] } satisfies PaladinAction;
    expect(plan(pc, action).ok).toBe(false);
    const fresh = step(pc, summon(pc, "Fey"));
    const hurt = step(fresh, { kind: "steedHp", change: "damage", amount: 15 });
    expect(plan(hurt, { ...action, target: { kind: "steed", feet: 6 } }).ok).toBe(false);
    expect(plan(hurt, { ...action, hp: 16 }).ok).toBe(false);
    expect(plan(hurt, { ...action, light: undefined }).ok).toBe(false);
    const healed = step(hurt, action);
    expect(healed.play.paladin?.steed).toMatchObject({ hp: 25, used: false });
    expect(healed.play.spent[HANDS]).toBe(13);
    expect(healed.vitals.currentHp).toBe(pc.vitals.currentHp);
    expect(healed.play.paladin?.last?.lines).toContain("Elk · +15 HP (includes Lightbringer +5)");
  });

  test("steed counter corrections do not replay healing, spell payment or a turn, and stay within their limits", () => {
    const pc = knight(5);
    const ability = { kind: "steedCounter", counter: "ability", change: "restore" } satisfies PaladinAction;
    const die = { ...ability, counter: "hitDie" } satisfies PaladinAction;
    expect(plan(pc, ability).ok).toBe(false);
    const fresh = step(pc, summon(pc, "Fey"));
    expect(plan(fresh, ability).ok).toBe(false);
    expect(plan(fresh, die).ok).toBe(false);
    const injured = step(fresh, { kind: "steedHp", change: "damage", amount: 6 });
    const rested = step(injured, { kind: "steedHp", change: "die", amount: 5 });
    const moved = step(rested, { kind: "step", unoccupied: true, feet: 30 });
    const restored = step(step(moved, ability), die);
    expect(restored.play.paladin?.steed).toMatchObject({ hp: 25, used: false, diceSpent: 0 });
    expect(restored.play.spent).toEqual(moved.play.spent);
    expect(restored.play.paladin?.last).toEqual(moved.play.paladin?.last);
    expect(restored.vitals).toEqual(moved.vitals);
    const spent = step(restored, { ...ability, change: "spend" });
    expect(plan(spent, { ...ability, change: "spend" }).ok).toBe(false);
    const spend = { ...die, change: "spend" } satisfies PaladinAction;
    expect(plan(step(step(spent, spend), spend), spend).ok).toBe(false);
  });

  test("a forced fall uses DC 10 and the rider's conditions, without taking movement or duplicating Prone", () => {
    const pc = knight(5);
    const mounted = step(step(pc, summon(pc, "Fey")), { kind: "mount", riding: true, feet: 5 });
    const held = step(mounted, { kind: "steedFall", total: 10 });
    expect(held.play.paladin?.steed?.riding).toBe(true);
    const fallen = step(held, { kind: "steedFall", total: 9 });
    expect(fallen.play.paladin?.steed?.riding).toBe(false);
    expect(fallen.play.conditions).toMatchObject([{ name: "Prone" }]);
    expect(plan(fallen, { kind: "steedFall", total: 5 }).ok).toBe(false);
    expect(fallen.play.spent).toEqual(mounted.play.spent);
    const staggered = knight(5, "devotion", ["Stunned", "Prone"]);
    staggered.play.paladin = mounted.play.paladin;
    const automatic = step(staggered, { kind: "steedFall", total: 20 });
    expect(automatic.play.paladin?.steed?.riding).toBe(false);
    expect(automatic.play.conditions.map(row => row.name)).toEqual(["Stunned", "Prone"]);
  });

  test("an involuntary fall cannot add a lasting condition behind the board's back", () => {
    const pc = knight(5);
    const mounted = step(step(pc, summon(pc, "Fey")), { kind: "mount", riding: true, feet: 5 });
    mounted.context.authority = {
      kind: "live", encounterId: 2, instanceId: 4, operationVersion: 9, vitals: mounted.vitals,
      combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false,
        conditions: [{ name: "Paralyzed", duration: 2, startedOnRound: 1 }] },
    };
    mounted.context.capabilities.liveActions = true;
    const result = step(mounted, { kind: "steedFall", total: 24 });
    expect(result.play.paladin?.steed?.riding).toBe(false);
    expect(result.play.conditions).toEqual([]);
    expect(result.play.paladin?.last?.lines).toContain("Apply Prone on the encounter board.");
  });

  test("a ridden mount cannot slam, and only a Fiend may glare at a visible creature within 60 feet", () => {
    const pc = knight(5);
    const fiend = step(pc, summon(pc, "Fiend"));
    const mounted = step(fiend, { kind: "mount", riding: true, feet: 5 });
    expect(plan(mounted, { kind: "steedAction", action: "Slam", feet: 5 }).ok).toBe(false);
    expect(plan(mounted, { kind: "steedAction", action: "Dash", feet: 0 }).ok).toBe(true);
    expect(plan(mounted, { kind: "step", feet: 5, unoccupied: true }).ok).toBe(false);
    const glare: PaladinAction = { kind: "glare", target: { name: "Wolf", feet: 60 }, visible: true };
    expect(plan(mounted, { ...glare, visible: false }).ok).toBe(false);
    expect(step(mounted, glare).play.paladin?.last?.lines[0]).toContain("Wisdom DC 14");
    expect(step(mounted, { kind: "riderDied" }).play.paladin?.steed).toBeUndefined();
  });
});
