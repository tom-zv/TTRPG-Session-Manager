import { describe, expect, test } from "vitest";
import type { PaladinAttack, PaladinStrike } from "shared/DTO/pcSheets/paladin.js";
import type { PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { armed, knight, plan, step } from "./fixtures.testSupport.js";
import { attackWeapons } from "./armory.js";
import { attackStats } from "./attack.js";
import { paladinOf } from "./traits.js";

const target = { name: "Ogre", feet: 5 };
const next = { kind: "turn", step: "start" } as const;
function attack(weapon: string, overrides: Partial<PaladinAttack> = {}): PaladinAttack {
  return { kind: "attack", weapon: `weapon:${weapon}`, grip: "one", mode: "normal", target, result: "hit", dice: [4], revision: 0, ...overrides };
}
function stats(sheet: PcSheet, input: PaladinAttack) {
  const paladin = paladinOf(sheet.build)!;
  const weapon = attackWeapons(sheet, paladin).find(row => row.id === input.weapon)!;
  return attackStats({ sheet, state: sheet.play.paladin!, paladin }, weapon, input);
}

describe("Paladin Attack", () => {
  test("Archery distinguishes ranged weapons from thrown melee weapons. Dueling and Thrown apply to the current grip only", () => {
    const pc = armed(knight(4), "Spear", "Dart");
    pc.build.classes[0].origin.applied!.push("effect.weapon=dueling", "effect.weapon=thrownWeapon", "effect.weapon=archery");
    const ready = step(pc, next);
    expect(stats(ready, attack("spear"))).toMatchObject({ attack: 5, damage: 5, sides: 6 });
    expect(stats(ready, attack("spear", { grip: "two" }))).toMatchObject({ attack: 5, damage: 3, sides: 8 });
    expect(stats(ready, attack("spear", { grip: "throw" }))).toMatchObject({ attack: 5, damage: 7 });
    expect(stats(ready, attack("spear", { grip: "throw", otherHeld: true }))).toMatchObject({ attack: 5, damage: 5 });
    expect(stats(ready, attack("dart", { grip: "shoot" }))).toMatchObject({ attack: 7, damage: 5, hit: "ranged" });
  });

  test("a linked Sacred Weapon shares the Attack action. A critical hit and its follow-up smite count each die once", () => {
    const pc = step(armed(knight(11), "Longsword", "Javelin"), next);
    const long = attack("longsword", { grip: "two", result: "critical", dice: [7, 4], radiant: true, radiantRoll: 6, mastery: { kind: "Sap" } });
    const blessed = step(pc, { kind: "sacredWeapon", held: true, weapon: "Longsword", weaponId: long.weapon });
    expect(stats(blessed, long)).toMatchObject({ attack: 10, sides: 10, sacredBonus: 3, count: 2, radiant: 2 });
    expect(stats(blessed, attack("javelin")).sacredBonus).toBe(0);
    const hit = step(blessed, long);
    expect(hit.play.paladin?.last?.lines[0]).toContain("14 radiant damage");
    expect(hit.play.paladin?.last?.lines).toContain("Radiant Strikes · 6 radiant");
    expect(hit.play.paladin?.marks).toMatchObject([{ target: "Ogre", kind: "Sap" }]);
    const spell = pc.calculated.spells.find(spell => spell.name === "Divine Smite")!;
    const smite: PaladinStrike = { kind: "strike", ...hit.play.paladin!.hit!, fromAttack: true,
      cast: { sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "freeUse", poolId: spell.rights!.poolId! } } };
    expect(plan(hit, { ...smite, critical: false }).ok).toBe(false);
    const paid = step(hit, smite);
    expect(paid.play.paladin?.last?.lines.join()).toContain("4d8 radiant");
    expect(paid.play.paladin?.last?.lines.join()).not.toContain("Radiant Strikes");
    const second = step(paid, attack("javelin"));
    expect(second.play.paladin?.attacks?.count).toBe(2);
    expect(plan(second, long).ok).toBe(false);
    expect(step(second, next).play.paladin?.marks).toEqual([]);
  });

  test("Great Weapon Fighting raises only the weapon dice, Graze on a miss deals just the ability modifier", () => {
    const pc = step(armed(knight(11, "devotion", [], ["greatWeapon"]), "Greatsword", "Longsword"), next);
    const great = attack("greatsword", { grip: "two", dice: [1, 2], radiantRoll: 1 });
    expect(plan(pc, { ...great, dice: [1, 7] }).ok).toBe(false);
    expect(plan(pc, { ...great, grip: "one" }).ok).toBe(false);
    const hit = step(pc, great);
    expect(hit.play.paladin?.last?.lines).toEqual(expect.arrayContaining(["Ogre · 9 slashing damage", "Radiant Strikes · 1 radiant"]));
    expect(stats(hit, attack("longsword")).great).toBe(false);
    expect(stats(hit, attack("longsword", { grip: "two" })).great).toBe(true);
    const graze = attack("greatsword", { grip: "two", dice: [], result: "miss", mastery: { kind: "Graze" } });
    expect(validatePcSheetCommand({ kind: "paladin", action: graze, expected: hit.revisions }).ok).toBe(true);
    const miss = step(hit, graze);
    expect(miss.play.paladin?.last?.lines).toContain("Graze · 3 slashing damage");
    expect(miss.play.paladin?.hit).toBeUndefined();
  });

  test("Cleave checks both distances, requires the same weapon and removes only a positive damage modifier on the extra attack", () => {
    const pc = step(armed(knight(2), "Halberd", "Greataxe"), next);
    const first = attack("halberd", { grip: "two", mastery: { kind: "Cleave" } });
    const cleave = attack("halberd", { grip: "two", mode: "cleave", target: { name: "Goblin", feet: 10 }, cleaveFeet: 5 });
    expect(plan(pc, cleave).ok).toBe(false);
    const hit = step(pc, first);
    for (const bad of [{ weapon: "weapon:greataxe" }, { target }, { target: { name: "Foe", feet: 11 } }, { cleaveFeet: 6 }]) {
      expect(plan(hit, { ...cleave, ...bad }).ok).toBe(false);
    }
    const paid = step(hit, cleave);
    expect(paid.play.paladin?.last?.lines[0]).toContain("4 slashing damage");
    expect(plan(paid, cleave).ok).toBe(false);
  });

  test("Vex carries into the next turn and only one attack. Nick and Light share one extra attack and only Light spends the bonus action", () => {
    const pc = step(armed(knight(2, "glory", [], ["twoWeapons"]), "Shortsword", "Dagger"), next);
    const vex = attack("shortsword", { mastery: { kind: "Vex", dealtDamage: true } });
    const nick = attack("dagger", { mode: "nick" });
    expect(plan(pc, nick).ok).toBe(false);
    expect(plan(pc, { ...vex, mastery: { kind: "Vex", dealtDamage: false } }).ok).toBe(false);
    const hit = step(pc, vex);
    expect(stats(hit, nick).advantage).toEqual(["Vex"]);
    expect(stats(hit, { ...nick, target: { name: "Bear", feet: 5 } }).advantage).toEqual([]);
    expect(stats(step(hit, next), nick).advantage).toEqual(["Vex"]);
    const end = { kind: "turn", step: "end" } as const;
    expect(stats(step(hit, end), nick).advantage).toEqual(["Vex"]);
    expect(stats(step(step(hit, next), end), nick).advantage).toEqual([]);
    expect(plan(step(hit, end), vex).ok).toBe(false);
    expect(stats(step(step(hit, next), next), nick).advantage).toEqual([]);
    const extra = step(hit, nick);
    expect(extra.play.paladin?.last?.lines[0]).toContain("7 piercing damage");
    expect(extra.play.paladin?.turn?.["bonus action"]).toBeUndefined();
    expect(extra.play.paladin?.marks).toEqual([]);
    expect(plan(extra, { ...nick, mode: "light" }).ok).toBe(false);
    const light = step(hit, { ...nick, mode: "light" });
    expect(light.play.paladin?.turn?.["bonus action"]).toBe("Attack · Dagger");
    expect(plan(light, nick).ok).toBe(false);
    const ordinary = step(armed(knight(1), "Shortsword", "Dagger"), next);
    expect(step(step(ordinary, vex), nick).play.paladin?.last?.lines[0]).toContain("4 piercing damage");
  });

  test("a thrown melee weapon can slow only on damage. A vow offsets long range. Exceeding maximum range or replaying changed gear fails", () => {
    const pc = step(armed(knight(11, "vengeance"), "Javelin", "Longbow"), next);
    const javelin = attack("javelin", { grip: "throw", target: { ...target, feet: 100 }, mastery: { kind: "Slow", dealtDamage: true } });
    const vow = step(pc, { kind: "vow", target, visible: true });
    expect(stats(vow, javelin)).toMatchObject({ hit: "thrown", advantage: ["Vow of Enmity"], disadvantage: ["Long range"], radiant: 1 });
    const bow = attack("longbow", { grip: "shoot" });
    expect(stats(vow, bow)).toMatchObject({ hit: "ranged", disadvantage: ["Heavy · DEX below 13"], radiant: 0 });
    for (const bad of [{ revision: 1 }, { target: { ...target, feet: 121 } }, { grip: "one" } as const]) expect(plan(vow, { ...javelin, ...bad }).ok).toBe(false);
    expect(plan(vow, { ...javelin, mastery: { kind: "Slow", dealtDamage: false } }).ok).toBe(false);
    const hit = step(step(vow, javelin), javelin);
    expect(hit.play.paladin?.marks).toHaveLength(1);
    expect(step(hit, { kind: "removeMark", target: target.name, property: "Slow" }).play.paladin?.marks).toEqual([]);
  });

  test("Topple uses the attack ability and PB. Push rejects a Huge creature and other unearned mastery claims", () => {
    const pc = step(armed(knight(5), "Battleaxe", "Warhammer"), next);
    const topple = attack("battleaxe", { mastery: { kind: "Topple", saved: false } });
    const push = attack("warhammer", { mastery: { kind: "Push", feet: 10, largeOrSmaller: true } });
    expect(plan(pc, { ...topple, weapon: "weapon:warhammer" }).ok).toBe(false);
    expect(plan(pc, { ...push, mastery: { kind: "Push", feet: 10, largeOrSmaller: false } }).ok).toBe(false);
    expect(plan(pc, { ...topple, object: true }).ok).toBe(false);
    const hit = step(pc, topple);
    expect(hit.play.paladin?.last?.lines).toContain("Topple · Constitution DC 14 · Prone");
    expect(step(hit, push).play.paladin?.last?.lines).toContain("Push · 10 ft. straight away from you");
    expect(plan(knight(5), topple).ok).toBe(false);
  });

  test("a mastery given up for a Hunter's beast is gone from the Paladin's own attacks", () => {
    const pc = step(armed(knight(5), "Battleaxe", "Warhammer"), next);
    const [{ id: classId }] = pc.build.classes;
    const given = { ref: `class:${classId}` as const, key: "weapon-mastery-1", at: 0, weapon: "weapon:battleaxe", property: "Slow" as const };
    const shared = { ...pc, play: { ...pc.play, beastMastery: { classId, featureId: "companion" as PcFeatureId, given } } };
    expect(plan(shared, attack("battleaxe", { mastery: { kind: "Topple", saved: false } })).ok).toBe(false);
    expect(plan(shared, attack("warhammer", { mastery: { kind: "Push", feet: 10, largeOrSmaller: true } })).ok).toBe(true);
  });

  test("Unarmed Fighting deals grapple damage to a single creature at the start of a turn", () => {
    const pc = step(knight(2, "devotion", [], ["unarmed"]), next);
    const action = { kind: "grappleDamage", target: "Orc", rolled: 3, start: true } as const;
    expect(plan(pc, { ...action, start: false }).ok).toBe(false);
    const paid = step(pc, action);
    expect(paid.play.paladin?.last?.lines[0]).toContain("3 bludgeoning");
    expect(plan(paid, action).ok).toBe(false);
    expect(plan(step(paid, next), action).ok).toBe(true);
  });
});
