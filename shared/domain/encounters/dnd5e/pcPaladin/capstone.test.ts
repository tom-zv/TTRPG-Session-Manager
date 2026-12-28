import { describe, expect, test } from "vitest";
import type { PaladinCapstone } from "shared/DTO/pcSheets/paladin.js";
import { auraFor, paladinDefenseSummary } from "./aura.js";
import { knight, plan, step } from "./fixtures.testSupport.js";
import { restPaladin } from "./state.js";
import { paladinOf, type PaladinOath } from "./traits.js";

const activate = (rule: PaladinCapstone) => ({ kind: "capstone", rule, mode: "activate" } as const);
const restore = (rule: PaladinCapstone) => ({ kind: "capstone", rule, mode: "restore", slotId: "slot:5" } as const);
const turn = { kind: "turn", step: "start" } as const;

describe("Paladin oath powers at level 20", () => {
  test.each<[PaladinOath, PaladinCapstone, number]>([
    ["ebon", "horsemen", 100], ["devotion", "nimbus", 100], ["glory", "legend", 100], ["ancients", "elder", 10],
    ["vengeance", "angel", 100], ["genies", "scion", 100], ["holy", "deliverance", 100],
  ])("%s can restore %s with an unrestricted level 5 slot, separately from its bonus action", (oath, rule, rounds) => {
    const pc = step(knight(20, oath), turn);
    expect(plan(knight(19, oath), activate(rule)).ok).toBe(false);
    expect(plan(pc, restore(rule)).ok).toBe(false);
    const active = step(pc, activate(rule));
    expect(active.play.paladin?.effects?.[rule]?.rounds).toBe(rounds);
    expect(plan(active, { ...restore(rule), slotId: "slot:4" }).ok).toBe(false);
    const ready = step(active, restore(rule));
    expect(ready.play.spent["slot:5"]).toBe(1);
    expect(ready.play.paladin?.slotCast).toBeUndefined();
    expect(ready.play.paladin?.turn?.["bonus action"]).toBeDefined();
    expect(plan(ready, activate(rule)).ok).toBe(false);
    const again = step(step(ready, turn), activate(rule));
    expect(again.play.paladin?.effects?.[rule]?.rounds).toBe(rounds);
    expect(restPaladin(again.play, false).paladin?.effects?.[rule]).toBeUndefined();
  });

  test("a projected Elder Champion regenerates on turn start only, without exceeding the HP maximum", () => {
    let pc = step(knight(20, "ancients"), activate("elder"));
    expect(pc.vitals.currentHp).toBe(24);
    pc = step(pc, turn);
    expect(pc.vitals.currentHp).toBe(34);
    const steed = pc.calculated.spells.find(spell => spell.name === "Find Steed")!;
    const summon = { kind: "summon", form: "Elk", type: "Fey", unoccupied: true, feet: 5, swift: true,
      cast: { sourceId: steed.sourceId, spellId: steed.id, payment: { kind: "freeUse", poolId: steed.rights!.poolId! } } } as const;
    expect(plan(knight(20, "ancients"), summon).ok).toBe(false);
    pc = step(pc, summon);
    expect(pc.play.paladin?.turn).toEqual({ "bonus action": "Find Steed" });
    expect(pc.play.paladin?.steed?.form).toBe("Elk");
    for (let i = 0; i < 9; i++) pc = step(pc, turn);
    expect(pc.vitals.currentHp).toBe(pc.vitals.maxHp);
    expect(pc.play.paladin?.effects?.elder).toBeUndefined();
  });

  test("Watchers spend a slot to activate again, and a successful save wards only that creature for 24 hours", () => {
    const pc = knight(20, "watchers");
    const active = step(pc, activate("bulwark"));
    expect(plan(active, restore("bulwark")).ok).toBe(false);
    const banish = { kind: "banish", creature: "Fey", damaged: true, saved: true, native: false } as const;
    const saved = step(active, banish);
    expect(plan(saved, { ...banish, creature: "FEY" }).ok).toBe(false);
    const again = step(saved, { ...activate("bulwark"), slotId: "slot:5" });
    expect(again.play.spent["slot:5"]).toBe(1);
    expect(restPaladin(again.play, true).paladin?.protectedFromBanishment?.[0].rounds).toBe(9600);
    expect(step(again, { ...banish, creature: "Imp", saved: false }).play.paladin?.last?.lines[0]).toContain("Banished");
  });

  test("the original once-per-rest powers never restore with a slot and their benefits end on release", () => {
    const crown = step(knight(20, "crown"), activate("exalted"));
    expect(plan(crown, restore("exalted")).ok).toBe(false);
    expect(auraFor(crown, paladinOf(crown.build)!, { role: "ally", feet: 30 })).toContain("Advantage on Wisdom and death saves");
    const conqueror = knight(20, "conquest");
    const empowered = step(conqueror, activate("invincible"));
    expect(empowered.calculated.attacksPerAction).toBe(conqueror.calculated.attacksPerAction + 1);
    expect(empowered.calculated.defenses.resist).toContainEqual({ value: "fire", sourceLabel: "Invincible Conqueror" });
    expect(empowered.calculated.defenses.resist.filter(row => row.sourceLabel === "Invincible Conqueror")).toHaveLength(13);
    const ended = step(empowered, { kind: "end", effect: "invincible" });
    expect(ended.calculated.defenses).toEqual(conqueror.calculated.defenses);
    expect(ended.calculated.attacksPerAction).toBe(conqueror.calculated.attacksPerAction);
    expect(ended.play.spent).toEqual(empowered.play.spent);
    const dread = step(knight(20, "oathbreaker"), activate("dread"));
    const shadow = { kind: "shadow", target: { name: "A", feet: 30 }, result: "critical" } as const;
    expect(step(dread, shadow).play.paladin?.last?.lines[0]).toContain("6d10 + 3 necrotic");
    expect(plan(dread, { ...shadow, target: { name: "A", feet: 31 } }).ok).toBe(false);
  });

  test("winged forms add a temporary flying speed, Glory converts just one weapon miss per turn", () => {
    const wings = step(knight(20, "vengeance"), activate("angel"));
    expect(wings.calculated.speeds.fly).toBe(60);
    expect(step(wings, { kind: "end", effect: "angel" }).calculated.speeds.fly).toBeUndefined();
    const flyer = knight(20, "genies");
    flyer.entity.speeds.fly = 75;
    expect(step(flyer, activate("scion")).calculated.speeds.fly).toBe(75);
    const hero = step(step(knight(20, "glory"), turn), activate("legend"));
    const hit = { kind: "legendHit", missed: true } as const;
    const first = step(hero, hit);
    expect(plan(first, hit).ok).toBe(false);
    expect(plan(step(first, turn), hit).ok).toBe(true);
  });

  test("Emissary protection ends only against the affected creature through the next long rest", () => {
    const pc = knight(20, "redemption");
    expect(pc.calculated.defenses.resist).toHaveLength(13);
    expect(paladinDefenseSummary(pc.calculated.defenses.resist)).toEqual([
      { value: "All damage", note: expect.stringContaining("other creatures") },
    ]);
    const hit = { kind: "emissary", event: "hit", damage: 19, creature: "Imp" } as const;
    expect(step(pc, hit).play.paladin?.last?.lines).toContain("Imp · 4 radiant");
    const after = step(pc, { kind: "emissary", event: "aggression", creature: "Imp" });
    expect(plan(after, hit).ok).toBe(false);
    expect(plan(after, { ...hit, creature: "Ogre" }).ok).toBe(true);
    expect(restPaladin(after.play, false).paladin?.excluded).toEqual(["Imp"]);
    expect(restPaladin(after.play, true).paladin?.excluded).toBeUndefined();
  });
});
