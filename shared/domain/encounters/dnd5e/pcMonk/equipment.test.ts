import { describe, expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { AttackKind } from "shared/domain/dnd5e/statChange.js";
import type { PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { option } from "../pcAcquire/fixtures.testSupport.js";
import { pcWithOptionMarks } from "../pcAcquire/marks.js";
import { pcMonk } from "./grants.js";
import { kenseiIssue, otherKenseiPicks } from "./kensei.js";
import { feature, held, marked, rest, sheetOf } from "./monk.testSupport.js";

const weapon = (name: string, dice: string, weaponCategory: "simple" | "martial", ranged: boolean, properties: string[] = []): PcInventoryRow => ({
  rowId: name, name, quantity: 1, equipped: true,
  rules: { category: ranged ? "ranged weapon" : "melee weapon", weapon: { name, damage: { dice, type: "piercing" }, weaponCategory, properties } },
});
const handCrossbow = weapon("Hand Crossbow", "1d6", "martial", true, ["Light"]);
const spear = weapon("Spear", "1d6", "simple", false, ["Thrown"]);
const bow = weapon("Longbow", "1d8", "martial", true, ["Heavy", "Two-Handed"]);
const sword: PcInventoryRow = { ...weapon("Longsword", "1d8", "martial", false), itemId: 11 };
const net: PcInventoryRow = { rowId: "net", name: "Net", quantity: 1, equipped: true, rules: { category: "ranged weapon" } };
const shield: PcInventoryRow = { ...net, name: "Shield", rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] } };
const pick = (key: string, type: string) => ({ key: `kensei-${key}`, selections: [{ key: `weapon:${type}`, label: type }] });
const chosen = feature("kenseiWeapons", { choices: [pick("melee", "longsword"), pick("ranged", "longbow")] });
const calculated = (build: PcBuild, ...inventory: PcInventoryRow[]) => sheetOf(build, { inventory }).calculated;
const strike = (build: PcBuild, ...inventory: PcInventoryRow[]) => calculated(build, ...inventory).attacks.find(attack => attack.id === "unarmed:strike")!;
const natural = (id: string) => feature("dexterous", {
  id: id as PcFeature["id"], classId: undefined, source: { name: id, applied: ["effect.unarmed=" + id] },
});
const plus = (amount: number, kind: AttackKind = "unarmed", when?: string) => (["attack", "damage"] as const).map((to): ItemEffect => ({ kind: "add", to, amount, only: { with: [kind] }, ...(when && { when }) }));
const wraps: PcInventoryRow = { rowId: "wraps", name: "Wraps", quantity: 1, equipped: true, rules: { effects: plus(2) } };
const tattoo: PcInventoryRow = { ...wraps, rowId: "tattoo", name: "Tattoo", copy: { attuned: true }, rules: { requiresAttunement: true, effects: plus(1), monkGear: { kind: "tattoo" } } };

describe("Martial Arts and equipped gear", () => {
  test.each([["claws6", "slashing"], ["horns6", "piercing"], ["hooves6", "bludgeoning"]])(
    "a named Unarmed Strike (%s) uses the Martial Arts die while respecting worn gear",
    (id, type) => {
      const build = held(17, undefined, [natural(id)]);
      const sheet = sheetOf(build, { inventory: [wraps] });
      const option = "unarmed:" + id;
      expect(sheet.calculated.attacks.find(row => row.id === option)).toMatchObject({
        rollValue: 12, damageValues: [{ type, expression: "1d12+6" }],
      });
      const guarded = sheetOf(build, { inventory: [wraps, shield] });
      expect(guarded.calculated.attacks.find(row => row.id === option)).toMatchObject({
        rollValue: 7, damageValues: [{ type, expression: "1d6+1" }],
      });
    },
  );

  test("the two Dhampir bites differ for strike bonuses", () => {
    const insignia: PcInventoryRow = { ...wraps, rowId: "claws", name: "Insignia", rules: { effects: [...plus(1), ...plus(1, "meleeWeapon", "with a natural weapon")] } };
    const bite = (id: string) => calculated(held(11, undefined, [natural(id)]), tattoo, wraps, insignia)
      .attacks.find(row => row.name === "Vampiric Bite")!;
    // A natural weapon is no Unarmed Strike. The Insignia says both, and the sheet knows only the strike.
    expect(bite("vampiricBite")).toMatchObject({ rollValue: 8, damageValues: [{ type: "piercing", expression: "1d10+4" }],
      attackCard: { counts: [], calls: [{ source: "Insignia", amount: 1, when: "with a natural weapon" }] } });
    expect(bite("vampiricBiteDamage")).toMatchObject({ rollValue: 12, damageValues: [{ expression: expect.stringMatching(/^1d4\+/) as string }] });
  });

  test("Dedicated Weapon marks an eligible attack when a rest finishes, including an interrupted long rest with short-rest benefits", () => {
    const build = held(11, undefined, [feature("dedicated", { source: marked("dedicated", "effect.weapon=dedicatedWeapon") })]);
    build.training.weapons.push("Longsword", "Longbow");
    const weaponAttack = calculated(build, sword).suggestedAttacks[0].stored;
    const heavyAttack = calculated(build, bow).suggestedAttacks[0].stored;
    const sheet = sheetOf({ ...build, attacks: [weaponAttack, heavyAttack] }, { inventory: [sword] });
    expect(sheet.calculated.attacks[0].damageValues[0].expression).toBe("1d8-1");
    expect(() => rest(sheet, { kind: "short", completed: true, dedicatedWeaponId: heavyAttack.id })).toThrow("eligible weapon");
    const dedicated = rest(sheet, { kind: "long", completed: false, completedShortRest: { dedicatedWeaponId: weaponAttack.id } });
    expect(dedicated.build.dedicatedWeaponId).toBe(weaponAttack.id);
    expect(dedicated.revisions.build).toBe(sheet.revisions.build + 1);
    expect(dedicated.calculated.attacks[0].damageValues[0].expression).toBe("1d10+4");
    expect(rest(dedicated, { kind: "short", completed: true }).revisions.build).toBe(dedicated.revisions.build);
  });
  test.each([[1, 6, 30], [2, 6, 40], [5, 8, 40], [6, 8, 45], [10, 8, 50], [11, 10, 50], [14, 10, 55], [17, 12, 55], [18, 12, 60]])
    ("uses class level %i for die and movement with compatible gear", (level, sides, speed) => {
      const build = held(level);
      const at = calculated(build, spear);
      expect(at.attacks[0].damageValues[0].expression).toBe(`1d${sides}+4`);
      expect(at.suggestedAttacks[0].damageValues[0].expression).toBe(`1d${sides}+4`);
      expect(at.speeds.walk).toBe(speed);
      expect(calculated(build, spear, shield).speeds.walk).toBe(30);
    });

  test("Light ranged, a non-Light martial melee weapon and a PHB net stop Martial Arts without costing movement", () => {
    const build = held(11);
    for (const blocks of [handCrossbow, sword, net]) {
      expect(strike(build, spear, blocks).roll).toMatchObject({ ability: "str" });
      expect(calculated(build, spear, blocks).speeds.walk).toBe(50);
      expect(calculated(build, spear, blocks).suggestedAttacks[0].damageValues[0].expression).toBe("1d6-1");
    }
    expect(strike(build, spear, { ...handCrossbow, equipped: false }).roll).toMatchObject({ ability: "dex" });
  });

  test("adding a suggested attack keeps its own dice and ability, then recalculates as gear and level change", () => {
    const build = held(5);
    const added = calculated(build, spear).suggestedAttacks[0].stored;
    expect(added).toMatchObject({ roll: { ability: "str" }, damage: [{ dice: { sides: 6 } }] });
    const attack = (build: PcBuild, ...others: PcInventoryRow[]) =>
      calculated({ ...build, attacks: [added] }, spear, ...others).attacks[0].damageValues[0].expression;
    expect(attack(build)).toBe("1d8+4");
    expect(attack(held(17))).toBe("1d12+4");
    expect(attack(build, shield)).toBe("1d6-1");
    expect(attack(build, net)).toBe("1d6-1");
    expect(added.damage[0].dice?.sides).toBe(6);
  });
});

describe("Kensei", () => {
  test("the saved types cover renamed copies, including Longbow, and follow their award", () => {
    const build = held(11, "kensei", [chosen]);
    const at = calculated(build, { ...sword, name: "Dawn" }, bow);
    expect(at.suggestedAttacks.map(attack => [attack.rollValue, attack.damageValues[0].expression])).toEqual([[8, "1d10+4"], [8, "1d10+4"]]);
    expect(at.attacks[0].roll).toMatchObject({ ability: "dex" });
    expect(strike(held(11, "death", [chosen]), bow).roll).toMatchObject({ ability: "str" });
    expect(strike(held(2, "kensei", [chosen]), bow).roll).toMatchObject({ ability: "str" });
    expect(strike(build, bow, handCrossbow).roll).toMatchObject({ ability: "str" });
  });

  test("a fixed one-point blowgun uses one Martial Arts die on the saved weapon", () => {
    const build = held(6, "kensei", [chosen, feature("blade", { choices: [pick("6", "blowgun")] })]);
    const blowgun = weapon("Blowgun", "1", "martial", true, ["Loading"]);
    const attack = calculated(build, blowgun).suggestedAttacks[0];
    expect(attack.damageValues[0].expression).toBe("1d8+4");
    expect(calculated({ ...build, attacks: [attack.stored] }, blowgun).attacks[0].damageValues[0].expression).toBe("1d8+4");
  });

  test("other selected types are excluded, and a repeated answer is rejected through the server's check", () => {
    const build = held(6, "kensei", [chosen, feature("blade", { choices: [pick("6", "longbow")] })]);
    expect(otherKenseiPicks(build, "kensei-6")).toEqual(new Set(["weapon:longsword", "weapon:longbow"]));
    expect(kenseiIssue(build, ref => ref === `feature:${build.features.at(-1)!.id}`)).toMatchObject({ key: "kensei-6" });
    expect(kenseiIssue(held(6, "kensei", [chosen]), () => true)).toBeUndefined();
  });

  test("an edited copy, a typed name and a feature on another class cannot manufacture a grant", () => {
    const copied = option(12, "class", "Monk", { metadata: { monkRule: "monk" } });
    for (const origin of ["edited", "homebrew"] as const) {
      const entry = pcWithOptionMarks(marked("monk"), { ...copied, origin });
      expect(entry.applied).toBeUndefined();
    }
    expect(pcWithOptionMarks({ name: "Monk" } as PcFeature["source"], { ...copied, origin: "imported" }).applied).toEqual(["effect.monk=monk"]);
    const wrong = { ...chosen, classId: "other" as PcFeature["classId"] };
    expect(pcMonk(held(17, "kensei", [wrong]))?.has("kenseiWeapons")).toBe(false);
  });
});
