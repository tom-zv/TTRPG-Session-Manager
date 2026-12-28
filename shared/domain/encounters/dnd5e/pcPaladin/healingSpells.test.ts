import { describe, expect, test } from "vitest";
import type { HealingCast, SpellRecipient } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { CHANNEL, healer, plan, step } from "./fixtures.testSupport.js";
import { HEALING_SPELLS, type HealingSpell } from "./healingSpells.js";

const myself: SpellRecipient = { target: { kind: "self" }, rolled: 9 };
const turn = { kind: "turn", step: "start" } as const;
const prayer = "Prayer of Healing";
const cast = (pc: PcSheet, name: HealingSpell, targets = [myself], rank: number = HEALING_SPELLS[name].level): Extract<HealingCast, { kind: "spellHeal" }> => ({
  kind: "spellHeal", targets, confirmed: true, cast: { sourceId: pc.build.spellSources[0].id, spellId: name as PcSpellId,
    payment: { kind: "slot", poolId: `slot:${rank}` } },
});

describe("Paladin healing spells", () => {
  test("the paid slot sets the dice. A mounted steed receives actual healing after the cap, with no second charge", () => {
    const pc = healer();
    const spell = pc.calculated.spells.find(row => row.name === "Find Steed")!;
    const steed = step(pc, { kind: "summon", cast: { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: "freeUse", poolId: spell.rights!.poolId! } },
      form: "Mare", type: "Celestial", feet: 5, unoccupied: true });
    const hurt = step(steed, { kind: "steedHp", amount: 12, change: "damage" });
    const mounted = step(hurt, { kind: "mount", riding: true, feet: 5 });
    const wounded = projectPcSheet({ ...mounted, inventory: [], currentHp: 54 });
    const high = [{ ...myself, rolled: 32 }];
    expect(plan(wounded, cast(wounded, "Cure Wounds", high)).ok).toBe(false);
    const healed = step(wounded, cast(wounded, "Cure Wounds", high, 2));
    expect(healed.vitals.currentHp).toBe(60);
    expect(healed.play.paladin?.steed?.hp).toBe(19);
    expect(healed.play.spent["slot:2"]).toBe(1);
    const touch = cast(healed, "Cure Wounds", [{ target: { kind: "steed", feet: 5 }, rolled: 3 }]);
    expect(step(healed, touch).play.paladin?.steed?.hp).toBe(25);
    expect(plan(healed, { ...touch, targets: [{ target: { kind: "steed", feet: 10 }, rolled: 3 }] }).ok).toBe(false);
  });

  test("Mass Healing Word checks every target, applies each Lightbringer die in range and halves only actual healing to others", () => {
    const pc = step(healer(true), { kind: "beacon", ally: { name: "Orr", feet: 40 } });
    const ally = (name: string, feet: number): SpellRecipient => ({ target: { kind: "other", feet, name, missing: 7, bloodied: true }, rolled: 8 });
    const targets = [{ ...myself, rolled: 8, light: 2 }, { ...ally("Eris", 30), light: 5 }, ally("Orr", 31)];
    const action = cast(pc, "Mass Healing Word", targets);
    expect(plan(pc, { ...action, confirmed: false }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [...targets, ally("Zed", 61)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [...targets, ally("eris", 31)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [ally("Eris", 30)] }).ok).toBe(false);
    const healed = step(step(pc, turn), action);
    expect(healed.vitals.currentHp).toBe(37);
    expect(healed.play.paladin?.last?.lines.filter(row => row.startsWith("Beacon"))).toEqual([
      "Beacon · Orr regains 6 HP", "Beacon · Orr regains 3 HP",
    ]);
    expect(healed.play.paladin?.turn?.["bonus action"]).toBe("Mass Healing Word");
    expect(healed.play.spent["slot:3"]).toBe(1);
  });

  test("Mass Cure Wounds checks the visible center and the 30-foot sphere separately", () => {
    const pc = healer();
    const other = (feet: number): SpellRecipient => ({ target: { kind: "other", name: "Scout", bloodied: false, feet }, rolled: 30 });
    const action = { ...cast(pc, "Mass Cure Wounds", [other(90)]), center: 60 };
    expect(plan(pc, action).ok).toBe(true);
    expect(plan(pc, { ...action, center: 61 }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [other(91)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [myself] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [myself], center: 30, confirmed: false }).ok).toBe(false);
  });

  test("Prayer grants a real Short Rest once per Long Rest, pays separately, and never carries a one-minute Beacon through the casting", () => {
    const pc = step(healer(true), { kind: "beacon", ally: { name: "Orr", feet: 40 } });
    const die = pc.calculated.pools.find(row => row.kind === "hitDie")!;
    const action = { ...cast(pc, prayer, [{ ...myself, light: 2 }]),
      prayer: { kind: "short", completed: true, hitDice: [{ poolId: die.id, roll: 5 }] } } satisfies HealingCast;
    expect(plan(pc, { ...action, confirmed: false }).ok).toBe(false);
    const rested = step(pc, action);
    expect(rested.vitals.currentHp).toBe(42);
    expect(rested.play.spent[die.id]).toBe(1);
    expect(rested.play.spent[CHANNEL]).toBeUndefined();
    expect(rested.play.spent["slot:2"]).toBe(1);
    expect(rested.play.paladin?.effects?.beacon).toBeUndefined();
    expect(rested.play.paladin?.last?.lines.join(" ")).not.toMatch(/Beacon/);
    const retry = cast(rested, prayer);
    expect(plan(rested, retry).ok).toBe(false);
    const doRest = (kind: "short" | "long") => applyPcSheetCommand(rested, { kind: "rest", expected: rested.revisions, rest: { kind, completed: true } });
    expect(doRest("short")).toMatchObject({ ok: true, change: { play: { paladin: { prayerUsed: true } } } });
    const long = doRest("long");
    if (!long.ok) throw new Error("Expected Long Rest.");
    expect(long.change.play?.paladin?.prayerUsed).toBeUndefined();
    expect(plan({ ...rested, play: long.change.play! }, retry).ok).toBe(true);
  });

  test("Aura of Vitality charges only on creation. Each following start allows one heal without another casting bonus", () => {
    const pc = healer(true);
    const spell = cast(pc, "Aura of Vitality", [{ ...myself, rolled: 2, light: 1 }]);
    const initial = step(pc, spell);
    expect(initial.vitals.currentHp).toBe(27);
    const pulse = { kind: "vitality", recipient: myself } as const;
    expect(plan(initial, pulse).ok).toBe(false);
    const next = step(initial, turn);
    expect(plan(next, { ...pulse, recipient: { ...myself, light: 2 } }).ok).toBe(false);
    const used = step(next, pulse);
    expect(used.vitals.currentHp).toBe(36);
    expect(used.play.spent).toEqual(initial.play.spent);
    expect(used.play.paladin?.turn).toEqual({});
    expect(plan(used, pulse).ok).toBe(false);
    let final = used;
    for (let i = 0; i < 9; i++) final = step(final, turn);
    expect(plan(final, pulse).ok).toBe(false);
  });
});
