import { describe, expect, test } from "vitest";
import type { PcAttack, PcBuild, PcFeature, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { option } from "../pcAcquire/fixtures.testSupport.js";
import { pcWithOptionMarks } from "../pcAcquire/marks.js";
import { pcItemPickMark } from "../pcItemPicks.js";
import { pcMonk } from "./grants.js";
import { kenseiIssue, otherKenseiPicks } from "./kensei.js";
import { attempt, feature, focusId, held, marked, rest, sheetOf, use } from "./monk.testSupport.js";

const weapon = (name: string, dice: string, weaponCategory: "simple" | "martial", ranged: boolean, properties: string[] = []): PcInventoryRow => ({
  rowId: name, name, quantity: 1, equipped: true,
  rules: { category: ranged ? "ranged weapon" : "melee weapon", weapon: { name, damage: { dice, type: "piercing" }, weaponCategory, properties } },
});
const handCrossbow = weapon("Hand Crossbow", "1d6", "martial", true, ["Light"]);
const spear = weapon("Spear", "1d6", "simple", false, ["Thrown"]);
const bow = weapon("Longbow", "1d8", "martial", true, ["Heavy", "Two-Handed"]);
const sword: PcInventoryRow = { ...weapon("Longsword", "1d8", "martial", false), itemId: 11 };
const net: PcInventoryRow = { rowId: "net", name: "Net", quantity: 1, equipped: true, rules: { category: "ranged weapon" } };
const shield: PcInventoryRow = { ...net, name: "Shield", rules: { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] } };
const pick = (key: string, type: string) => ({ key: `kensei-${key}`, selections: [{ key: `weapon:${type}`, label: type }] });
const chosen = feature("kenseiWeapons", { choices: [pick("melee", "longsword"), pick("ranged", "longbow")] });
const calculated = (build: PcBuild, ...inventory: PcInventoryRow[]) => sheetOf(build, { inventory }).calculated;
const strike = (build: PcBuild, ...inventory: PcInventoryRow[]) => calculated(build, ...inventory).attacks.find(attack => attack.id === "unarmed:strike")!;
const natural = (id: string) => feature("dexterous", {
  id: id as PcFeature["id"], classId: undefined, source: { name: id, applied: ["effect.unarmed=" + id] },
});
const wraps: PcInventoryRow = { rowId: "wraps", name: "Wraps", quantity: 1, equipped: true, rules: { monkGear: { kind: "wraps", bonus: 2 } } };
const tattoo: PcInventoryRow = { ...wraps, rowId: "tattoo", name: "Tattoo", copy: { attuned: true }, rules: { monkGear: { kind: "tattoo", bonus: 1 } } };

describe("Martial Arts and equipped gear", () => {
  test.each([["claws6", "slashing"], ["horns6", "piercing"], ["hooves6", "bludgeoning"]])(
    "a named Unarmed Strike (%s) can use Martial Arts and Force while respecting worn gear",
    (id, type) => {
      const build = held(17, undefined, [natural(id), "stun"]);
      const sheet = sheetOf(build, { inventory: [wraps] });
      const option = "unarmed:" + id;
      expect(sheet.calculated.attacks.find(row => row.id === option)).toMatchObject({
        rollValue: 12, damageValues: [{ type, expression: "1d12+6" }],
      });
      const blow = use(sheet, "unarmed", option, { choices: ["Force"], rolls: [12] });
      expect(blow.play.monk?.last?.result).toContain("= 18");
      const guarded = sheetOf(build, { inventory: [wraps, shield] });
      expect(guarded.calculated.attacks.find(row => row.id === option)).toMatchObject({
        rollValue: 7, damageValues: [{ type, expression: "1d6+1" }],
      });
      expect(attempt(guarded, "unarmed", option, { choices: ["Force"], rolls: [5] }).ok).toBe(false);
      expect(attempt(guarded, "martialArts", option, { choices: ["Force"], rolls: [7] }).ok).toBe(false);
      expect(use(guarded, "martialArts", option, { choices: [type], rolls: [6] }).play.monk?.last?.result).toContain("= 7");
    },
  );

  test("the two Dhampir bites differ for strike bonuses, bonus attacks and Eldritch Maul", () => {
    const insignia: PcInventoryRow = { ...wraps, rowId: "claws", rules: { monkGear: { kind: "insignia", bonus: 1 } } };
    const sheet = (id: string) => use(sheetOf(held(11, undefined, [natural(id), "stun"]), { inventory: [tattoo, wraps, insignia] }), "maul-tattoo", "maul");
    const legacy = sheet("vampiricBite");
    const revised = sheet("vampiricBiteDamage");
    const bite = (at: typeof legacy) => at.calculated.attacks.find(row => row.name === "Vampiric Bite")!;
    expect(bite(legacy)).toMatchObject({
      range: "15 ft", rollValue: 9, damageValues: [{ type: "piercing", expression: "1d10+5" }, { type: "force", expression: "1d6" }],
    });
    expect(bite(revised)).toMatchObject({ range: "15 ft", rollValue: 12, damage: [{ dice: { sides: 4 }, ability: "con", flat: 4 }, { type: "force" }] });
    expect(attempt(legacy, "unarmed", bite(legacy).id, { choices: ["Force"], rolls: [3] }).ok).toBe(false);
    expect(attempt(revised, "unarmed", bite(revised).id, { choices: ["Force"], rolls: [3] }).ok).toBe(true);
    expect(use(legacy, "stun", "attempt", { choices: ["Vampiric Bite"] }).play.spent[focusId]).toBe(1);
  });

  test("elemental strikes follow the same reach, damage type and live save as a plain strike", () => {
    const sheet = sheetOf(held(17, "elements", [natural("talons6"), "attune", "epitome"]));
    const active = use(sheet, "attune", "activate", { choices: ["Cold"] });
    expect(active.calculated.attacks.find(row => row.id === "unarmed:talons6")?.range).toBe("15 ft");
    const damage = { choices: ["Lightning"], rolls: [8] };
    expect(use(active, "martialArts", "unarmed:talons6", damage).play.monk?.last?.result).toMatch(/Lightning.*= 12.*Strength DC 17/);
    expect(attempt(use(active, "end", "attune"), "martialArts", "unarmed:talons6", damage).ok).toBe(false);
  });

  test("Maul reaches with a magic staff, preserves thrown ranges and skips ranged attacks and Acid Spit", () => {
    const staff: PcInventoryRow = { ...spear, rowId: "staff", name: "Staff", rules: { ...spear.rules, category: "staff" } };
    const thrown: PcInventoryRow = { ...spear, rules: { ...spear.rules, weapon: { ...spear.rules!.weapon!, range: "20/60" } } };
    const sheet = sheetOf(held(11, undefined, [natural("acidSpit")]), { inventory: [staff, thrown, bow, tattoo] });
    const active = use(sheet, "maul-tattoo", "maul");
    const [melee, both, ranged] = active.calculated.suggestedAttacks;
    expect(melee.range).toBe("15 ft");
    expect(melee.damage[1].type).toBe("force");
    expect(both.range).toContain("20/60");
    expect(both.notes).toContain("melee");
    expect(ranged.damage).toHaveLength(1);
    expect(active.calculated.attacks.find(row => row.name === "Acid Spit")?.damageValues).toEqual([{ type: "acid", expression: "3d10" }]);
    expect(use(active, "maulDamage", "extra", { rolls: [6] }).play.monk?.last?.result).toContain("= 6");
    expect(attempt(sheet, "maulDamage", "extra", { rolls: [6] }).ok).toBe(false);
    expect(attempt(sheetOf(sheet.build, { play: active.play }), "maulDamage", "extra", { rolls: [6] }).ok).toBe(false);
  });

  test("Clean Hits can adjust the extra Maul die without counting a second hit for Combo Strikes", () => {
    const sheet = sheetOf(held(11, undefined, ["fists", natural("claws6")]), { inventory: [tattoo] });
    const active = use(sheet, "maul-tattoo", "maul");
    const first = use(active, "martialArts", "unarmed:claws6", { target: "Red", rolls: [1] });
    expect(first.play.monk?.last?.result).toContain("= 7");
    const force = use(first, "maulDamage", "clean", { rolls: [1] });
    expect(force.play.monk?.last?.result).toContain("= 2");
    expect(use(force, "unarmed", "damage", { target: "Red", rolls: [1] }).play.monk?.last?.result).toContain("= 8");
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
  test("Sharpen applies to one chosen copy and never stacks with an existing magic weapon bonus", () => {
    const build = held(17, "kensei", [chosen, "sharpen"]);
    const enchanted: PcInventoryRow = { ...sword, rowId: "magic", rules: { ...sword.rules, effects: [{ kind: "attack", attackBonus: 1, damageBonus: 1 }] } };
    const sheet = sheetOf(build, { inventory: [sword, bow, enchanted] });
    expect(attempt(sheet, "sharpen", "3", { choices: ["magic"] }).ok).toBe(false);
    expect(attempt(sheet, "sharpen", "4", { choices: [sword.rowId] }).ok).toBe(false);
    const sharp = use(sheet, "sharpen", "3", { choices: [sword.rowId] });
    expect(sharp.calculated.suggestedAttacks.map(row => row.rollValue)).toEqual([13, 10, 11]);
    expect(sharp.calculated.suggestedAttacks[0].damageValues[0].expression).toBe("1d12+7");
    const swap = use(sharp, "sharpen", "1", { choices: [bow.rowId] });
    expect(swap.calculated.suggestedAttacks.map(row => row.rollValue)).toEqual([10, 11, 11]);
    expect(swap.play.spent[focusId]).toBe(4);
    // The added attack holds none of it, and keeps showing it while the blade is put away.
    const added = { ...build, attacks: [sharp.calculated.suggestedAttacks[0].stored] };
    for (const equipped of [true, false]) {
      expect(sheetOf(added, { play: sharp.play, inventory: [{ ...sword, equipped }] }).calculated.attacks[0].rollValue).toBe(13);
    }
    expect(sheetOf(added, { inventory: [sword] }).calculated.attacks[0].rollValue).toBe(10);
    expect(sheetOf(build, { play: sharp.play, inventory: [{ ...enchanted, rowId: sword.rowId }] })
      .calculated.suggestedAttacks[0].rollValue).toBe(11);
  });

  test("a stowed weapon that follows its item reads in every benefit as it does when equipped, and takes Sharpen only where the drawn one would", () => {
    const infusion: PcFeature = {
      id: "infusion" as PcFeature["id"], name: "Enhanced Weapon", category: "class", choices: [], paragraphs: [], itemRowId: sword.rowId,
      source: { name: "Enhanced Weapon", catalogId: 7, applied: [pcItemPickMark({ bond: "infusion", items: ["weapon"], bonus: { to: "weapon", amount: 1 } })] },
    };
    const plain = held(17, "kensei", [chosen, "sharpen"]);
    const infused = { ...plain, features: [...plain.features, infusion] };
    const attack = sheetOf(plain, { inventory: [sword] }).calculated.suggestedAttacks[0].stored;
    const line = (build: PcBuild, play: PcSheet["play"], equipped: boolean, copy: PcAttack = attack) => {
      const [shown] = sheetOf({ ...build, attacks: [copy] }, { play, inventory: [{ ...sword, equipped }, tattoo] }).calculated.attacks;
      return [shown.rollValue, shown.damageValues, shown.range];
    };
    const { play: sharp } = use(sheetOf({ ...plain, attacks: [attack] }, { inventory: [{ ...sword, equipped: false }, tattoo] }), "sharpen", "3", { choices: [sword.rowId] });
    const { play: both } = use(sheetOf(plain, { play: sharp, inventory: [sword, tattoo] }), "maul-tattoo", "maul");
    for (const build of [plain, infused]) for (const play of [sharp, both]) {
      expect(line(build, play, false)).toEqual(line(build, play, true));
    }
    expect(line(plain, both, false)).toEqual([13, [{ type: "piercing", expression: "1d12+7" }, { type: "force", expression: "1d6" }], "15 ft"]);
    expect(line(infused, sharp, false)[0]).toBe(11);
    const offered = (build: PcBuild, equipped: boolean) => attempt(sheetOf({ ...build, attacks: [attack] }, { inventory: [{ ...sword, equipped }] }), "sharpen", "3", { choices: [sword.rowId] }).ok;
    expect([offered(plain, false), offered(infused, false), offered(infused, true)]).toEqual([true, false, false]);
    // A copy that does not follow gets nothing while it is put away, as before.
    const copy = { ...attack, followsItem: undefined };
    expect(line(infused, both, false, copy)).toEqual([5, [{ type: "piercing", expression: "1d8-1" }], undefined]);
    // The benefits of the row do not reach the attack of an item that is no longer linked.
    const other = sheetOf({ ...plain, attacks: [attack] }, { play: both, inventory: [{ ...sword, itemId: 12 }, tattoo] }).calculated.attacks[0];
    expect([other.rollValue, other.damageValues.length]).toEqual([5, 1]);
  });

  test("Parry needs a held melee type, Shot a ranged attack, Accuracy any Monk weapon", () => {
    const build = held(17, "kensei", [chosen, "parry", "shot", "blade", "accuracy"]);
    const sheet = sheetOf(build, { inventory: [sword, bow, spear] });
    expect(attempt(sheet, "parry", "parry", { choices: [bow.rowId] }).ok).toBe(false);
    const parry = use(sheet, "parry", "parry", { choices: [sword.rowId] });
    expect(parry.calculated.ac.total).toBe(sheet.calculated.ac.total + 2);
    expect(sheetOf(build, { play: parry.play, inventory: [bow] }).calculated.ac.total).toBe(sheet.calculated.ac.total);
    expect(use(parry, "turn", "own").calculated.ac.total).toBe(sheet.calculated.ac.total);
    const shot = use(sheet, "shot", "shot");
    expect(use(shot, "shotDamage", "damage", { choices: [bow.rowId], rolls: [4] }).play.monk?.last?.result).toContain("= 4");
    const extra = use(sheet, "blade", "extra", { choices: [sword.rowId], rolls: [8] });
    expect(attempt(extra, "blade", "extra", { choices: [bow.rowId], rolls: [6] }).ok).toBe(false);
    expect(attempt(sheet, "blade", "extra", { choices: [spear.rowId], rolls: [6] }).ok).toBe(false);
    expect(use(sheet, "accuracy", spear.rowId, { rolls: [9] }).play.monk?.last?.result).toContain("= 19");
  });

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
