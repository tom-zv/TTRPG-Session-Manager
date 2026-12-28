import { describe, expect, test } from "vitest";
import type { PaladinAction, PaladinAttack, PaladinCast, PaladinStrike } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { namedReactions } from "../pcPlayEntries.js";
import { CHANNEL, inscribed, knight, plan, step, wearingAmulet } from "./fixtures.testSupport.js";
import { smiteDice } from "./strike.js";
import { devoutOptions } from "./devout.js";

const start = { kind: "turn", step: "start" } as const;
const target = { name: "Skeleton", feet: 5 };
const maul: PaladinAttack = { kind: "attack", weapon: "weapon:maul", grip: "two", mode: "normal", target, result: "hit", dice: [2, 5], revision: 0 };
const power = { kind: "frostMastery", roll: 27, cone: true, targets: [{ ...target, saved: true }] } as const;
const frost: PaladinAction = { ...power, targets: [...power.targets] };
const horsemen = { kind: "capstone", rule: "horsemen", mode: "activate" } as const;
const restore = { kind: "restoreMastery", slotId: "slot:4" } as const;

function cast(pc: PcSheet, name: string, slot?: number): PaladinCast {
  const spell = pc.calculated.spells.find(row => row.name === name)!;
  return { sourceId: spell.sourceId, spellId: spell.id,
    payment: slot ? { kind: "slot", poolId: `slot:${slot}` } : { kind: "freeUse", poolId: spell.rights!.poolId! } };
}
const strike = (pc: PcSheet, runic?: PaladinStrike["runic"]): PaladinStrike => ({
  kind: "strike", hit: "unarmed", target: "Solar", foe: "celestial", critical: false, cast: cast(pc, "Rune Strike"), runic,
});

describe("Runic Strikes and Runic Power", () => {
  test("Light, Heavy and extra class dice respect weapon, grip, target, first hit and turn", () => {
    const heavy = step(inscribed("Unholy"), start);
    const object = step(heavy, { ...maul, object: true });
    const first = step(object, { ...maul, runicRoll: 8 });
    expect(first.play.paladin?.last?.lines).toEqual(expect.arrayContaining(["Unholy · 3 necrotic", "Runic Strikes · 8 necrotic", "Ignore necrotic resistance"]));
    const fresh = step(first, start);
    const second = step(step(fresh, maul), maul);
    expect(second.play.paladin?.last?.lines.join(" ")).not.toContain("Unholy");
    const stowed = step(step(fresh, { kind: "wield", wielded: false }), maul);
    expect(stowed.play.paladin?.last?.lines.join(" ")).not.toContain("Unholy");
    const light = step(inscribed("Frost", 11, "scimitar"), start);
    const attack = { ...maul, grip: "one", weapon: "weapon:scimitar", dice: [4] } as const;
    const normal = { ...attack, dice: [...attack.dice] };
    expect(plan(light, { ...normal, frostRoll: 3 }).ok).toBe(false);
    const extra = step(step(light, normal), { ...normal, weapon: "weapon:dagger", mode: "nick", result: "critical", dice: [2, 3], frostRoll: 6 });
    expect(extra.play.paladin?.last?.lines).toContain("Frost · 6 cold");
  });

  test("a refused rider never charges the Rune Strike, bonus action or shared Channel", () => {
    const pc = step(inscribed("Blood", 3), start);
    const bad = strike(pc, { rune: "Frost", roll: 9 });
    expect(plan(pc, bad).ok).toBe(false);
    expect(pc.play.spent).toEqual({});
    expect(plan(pc, { ...bad, runic: { rune: "Blood", dealt: 80 } }).ok).toBe(false);
    const paid = step(pc, strike(pc, { rune: "Blood", dealt: 12 }));
    expect(paid.vitals.currentHp).toBe(36);
    expect(paid.play.spent[CHANNEL]).toBe(1);
    expect(paid.play.paladin?.turn?.["bonus action"]).toBe("Rune Strike");
    expect(paid.play.paladin?.last?.lines[0]).toContain("3d8 necrotic");
    expect(plan(step(paid, start), strike(pc)).ok).toBe(false);
    expect(smiteDice("Rune Strike", 5, "celestial", true).text).toBe("14d8 necrotic");
    expect(smiteDice("Scourge Strike", 4, "undead", false).text).toBe("5d6 necrotic");
    const frost = wearingAmulet(inscribed("Frost"));
    const used = step(frost, { ...strike(frost, { rune: "Frost", roll: 9 }), devout: devoutOptions(frost)[0].id });
    expect(used.play.spent[CHANNEL]).toBeUndefined();
    expect(devoutOptions(used)[0].current).toBe(0);
  });

  test("Leeching Strike healing never doubles on a critical. A Scourge save and the short Unholy curse stay separate", () => {
    const pc = inscribed("Unholy");
    const leech = { ...strike(pc), cast: cast(pc, "Leeching Strike", 3), critical: true };
    expect(plan(pc, { ...leech, leech: 13 }).ok).toBe(false);
    const healed = step(pc, { ...leech, leech: 12 });
    expect(healed.vitals.currentHp).toBe(36);
    expect(healed.play.paladin?.last?.lines[0]).toContain("6d8 necrotic");
    const scourge = { ...strike(pc), cast: cast(pc, "Scourge Strike", 1) };
    expect(step(pc, { ...scourge, scourgeSaved: true }).play.paladin?.spells).toBeUndefined();
    const poisoned = step(pc, { ...scourge, scourgeSaved: false });
    const cursed = step(step(poisoned, start), strike(pc, { rune: "Unholy" }));
    expect(cursed.play.paladin?.spells).toHaveLength(2);
    const ended = step(step(cursed, start), { kind: "turn", step: "end" });
    expect(ended.play.paladin?.spells).toMatchObject([{ name: "Scourge Strike · Solar" }]);
  });
});

describe("Runic Mastery", () => {
  test("Blood loses HP even with temporary HP, for a nearby visible other creature and one reaction", () => {
    const base = inscribed("Blood");
    const pc = step(projectPcSheet({ ...base, currentHp: 24, play: { ...base.play, tempHp: 31 }, inventory: [] }), start);
    const blood = { kind: "reaction", triggered: true, reaction: { rule: "runicMastery", target, damage: 2, visible: true } } as const;
    expect(namedReactions(pc).map(row => row.name)).toContain("Runic Mastery · Blood · Lose 20 HP");
    expect(namedReactions(inscribed("Frost")).map(row => row.name)).not.toContain("Runic Mastery · Blood · Lose 20 HP");
    expect(plan(pc, { ...blood, reaction: { ...blood.reaction, visible: false } }).ok).toBe(false);
    expect(plan(pc, { ...blood, reaction: { ...blood.reaction, target: { ...target, feet: 11 } } }).ok).toBe(false);
    const after = step(pc, blood);
    expect(after.vitals).toMatchObject({ currentHp: 4, tempHp: 31 });
    expect(after.play.paladin?.last?.lines[0]).toContain("2 → 0");
    expect(plan(after, blood).ok).toBe(false);
    expect(plan(knight(), blood).ok).toBe(false);
  });

  test("Frost replaces one attack, including when it is the first. Horsemen unlocks any effect and pays exactly rank 4 for another use", () => {
    const pc = step(inscribed("Blood"), start);
    expect(plan(pc, frost).ok).toBe(false);
    const active = step(pc, horsemen);
    const first = step(active, frost);
    expect(first.play.paladin?.last?.lines).toContain("Skeleton · 13 cold");
    expect(first.play.paladin?.turn?.action).toContain("Frost");
    const second = step(first, maul);
    expect(plan(second, maul).ok).toBe(false);
    expect(plan(first, { ...restore, slotId: "slot:5" }).ok).toBe(false);
    const again = step(second, restore);
    expect(again.play.spent["slot:4"]).toBe(1);
    expect(again.play.paladin?.slotCast).toBeUndefined();
    expect(plan(again, frost).ok).toBe(false);
    const later = step(step(again, start), maul);
    expect(plan(later, frost).ok).toBe(true);
  });

  test("Unholy costs an actual casting and Mastery while retaining the earlier concentration. The first hit bonus resets on a new turn", () => {
    const pc = step(inscribed("Unholy", 15), start);
    const action = { kind: "undeadSpirit", form: "Skeletal", cast: cast(pc, "Summon Undead", 4), feet: 90,
      visible: true, unoccupied: true, skull: true, mastery: false } as const;
    expect(plan(pc, { ...action, skull: false }).ok).toBe(false);
    const original = step(pc, action);
    const second = step(step(original, start), { ...action, mastery: true });
    expect(second.play.paladin?.spells).toMatchObject([
      { name: "Summon Undead", focus: true, rounds: 599 },
      { name: "Summon Undead · Unholy", rounds: 10, spirit: { tempHp: 18, mastery: 8, hp: 30 } },
    ]);
    const hit = { kind: "spiritAttack", result: "hit", index: 1, target, roll: 7 } as const;
    const first = step(second, hit);
    expect(first.play.paladin?.last?.lines).toContain("Unholy · 8 extra necrotic");
    const last = step(first, hit);
    expect(last.play.paladin?.last?.lines).not.toContain("Unholy · 8 extra necrotic");
    expect(plan(last, hit).ok).toBe(false);
    const next = step(step(last, start), hit);
    expect(next.play.paladin?.last?.lines).toContain("Unholy · 8 extra necrotic");
    const damaged = step(next, { kind: "spiritHp", index: 1, amount: 20, change: "damage" });
    expect(damaged.play.paladin?.spells?.[1].spirit).toMatchObject({ hp: 28, tempHp: 0 });
    expect(step(damaged, { kind: "spiritHp", index: 1, amount: 28, change: "damage" }).play.paladin?.spells).toHaveLength(1);
  });
});
