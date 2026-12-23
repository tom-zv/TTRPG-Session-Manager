import { describe, expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { PcAbility, PcAttack, PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import type { PcWeaponRule } from "./pcWeaponRules.js";

type Weapon = NonNullable<NonNullable<PcInventoryRow["rules"]>["weapon"]>;
interface Shape { category?: "melee weapon" | "ranged weapon" | "staff"; dice?: string; weapon?: Partial<Weapon>; effects?: ItemEffect[]; rarity?: string; quantity?: number }

/** An equipped weapon as the pinned items print it (items-base.json). */
const weapon = (name: string, weaponCategory: "simple" | "martial", properties: string[], { category = "melee weapon", dice = "1d6", effects, rarity = "none", quantity = 1, weapon: more }: Shape = {}): PcInventoryRow => ({
  rowId: name, name, quantity, equipped: true, rules: { category, ...(effects ? { effects } : {}), weapon: { name, ...(rarity === "none" ? {} : { rarity: rarity as "rare" }), damage: { dice, type: "piercing" }, weaponCategory, properties, ...more } },
});
const versatile = (versatileDice: string) => ({ damage: { dice: versatileDice === "1d10" ? "1d8" : "1d6", type: "slashing", versatileDice } });
const spear = weapon("Spear", "simple", ["Thrown", "Versatile"], { weapon: { range: "20/60", ...versatile("1d8") } });
const longsword = weapon("Longsword", "martial", ["Versatile"], { weapon: versatile("1d10") });
const shortsword = weapon("Shortsword", "martial", ["Finesse", "Light"]);
const lightSaber = weapon("Light blade", "martial", ["Light"]);
const greatclub = weapon("Greatclub", "simple", ["Two-Handed"], { dice: "1d8" });
const longbow = weapon("Longbow", "martial", ["Ammunition (arrow)", "Heavy", "Two-Handed"], { category: "ranged weapon", dice: "1d8" });
const shield: PcInventoryRow = { rowId: "shield", name: "Shield", quantity: 1, equipped: true, rules: { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] } };
const leather: PcInventoryRow = { rowId: "leather", name: "Leather", quantity: 1, equipped: true, rules: { category: "light armor", effects: [{ kind: "armorClass", mode: "base", value: 11 }] } };

const feature = (rules: PcWeaponRule[], id = rules.join()): PcFeature => ({
  id: id as PcFeature["id"], name: id, category: "class", choices: [], paragraphs: [],
  source: { name: id, applied: rules.map(rule => `effect.weapon=${rule}`) },
});

const entityOf = (scores: Partial<Record<PcAbility, number>>): DnD5eEntityDetails => ({
  templateId: 1, name: "Kiri", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...scores }, source: "homebrew", imported: false, locallyEdited: false,
});

/** Each equipped weapon's attack on a level 1 character (Proficiency Bonus 2), as `name +5 1d6+3`. */
function attacks(scores: Partial<Record<PcAbility, number>>, rules: PcWeaponRule[] | PcFeature[], rows: PcInventoryRow[], change: Partial<PcBuild> = {}, options: { notes?: true } = {}): string[] {
  const entity = entityOf(scores);
  const features = rules.map(rule => typeof rule === "string" ? feature([rule]) : rule);
  const build: PcBuild = { ...initialPcBuild(entity), features, ...change };
  return calculatePcSheet(entity, build, initialPcPlayState(), rows).suggestedAttacks.map(({ name, rollValue, damageValues, notes }) =>
    `${name} ${Number(rollValue) < 0 ? "" : "+"}${rollValue} ${damageValues[0].expression}${options.notes && notes ? `; ${notes}` : ""}`);
}

describe("Dexterity with Monk weapons", () => {
  const kiri = { str: 8, dex: 16 };

  test("a spear uses Dexterity without armor and shield, and Strength with either", () => {
    expect(attacks(kiri, ["monk2024"], [spear])).toEqual(["Spear +5 1d6+3"]);
    expect(attacks(kiri, ["monk2024"], [spear, shield])).toEqual(["Spear +1 1d6-1"]);
    expect(attacks(kiri, ["monk2024"], [spear, leather])).toEqual(["Spear +1 1d6-1"]);
    expect(attacks(kiri, [], [spear])).toEqual(["Spear +1 1d6-1"]);
  });

  test("the shield of the build's own armor option counts too", () => {
    const armor = { selectedId: "a", manual: null, options: [{ id: "a", label: "Shield", base: 10, shieldBonus: 2 }] } as unknown as PcBuild["armor"];
    expect(attacks(kiri, ["monk2024"], [spear], { armor })).toEqual(["Spear +1 1d6-1"]);
  });

  test("Dexterity is an offer: the better ability is used", () => {
    expect(attacks({ str: 16, dex: 14 }, ["monk2024"], [spear])).toEqual(["Spear +5 1d6+3"]);
    expect(attacks({ str: 16, dex: 14 }, ["monk2024"], [spear, shield])).toEqual(["Spear +5 1d6+3"]);
  });

  test("the 2024 list has martial weapons with Light, the 2014 list only the shortsword and no Two-Handed one", () => {
    const uses = (rule: PcWeaponRule, row: PcInventoryRow) => attacks(kiri, [rule], [row])[0].includes("+5");
    const rows = [spear, lightSaber, greatclub, longsword, weapon("Staff of Fire", "simple", ["Versatile"], { category: "staff" })];
    expect(rows.map(row => uses("monk2024", row))).toEqual([true, true, true, false, true]);
    expect(rows.map(row => uses("monk2014", row))).toEqual([true, false, false, false, true]);
  });

  test("another equipped weapon that is no Monk weapon ends it; a second Monk weapon does not", () => {
    expect(attacks(kiri, ["monk2024"], [spear, longbow])).toEqual(["Spear +1 1d6-1", "Longbow +5 1d8+3"]);
    expect(attacks(kiri, ["monk2024"], [spear, shortsword])).toEqual(["Spear +5 1d6+3", "Shortsword +5 1d6+3"]);
    expect(attacks(kiri, ["monk2024"], [spear, { ...longbow, equipped: undefined }])).toEqual(["Spear +5 1d6+3"]);
  });
});

describe("Intelligence with a magic weapon", () => {
  const anvil = { str: 14, dex: 10, int: 16 };
  const magic = (rarity: string, effects?: ItemEffect[]) => weapon("Longsword", "martial", ["Versatile"], { dice: "1d8", rarity, effects });

  test("a +1 Longsword uses Intelligence with its own bonus once, a plain one Strength", () => {
    const plusOne = magic("uncommon", [{ kind: "attack", attackBonus: 1, damageBonus: 1 }]);
    expect(attacks(anvil, ["magicIntelligence"], [plusOne])).toEqual(["Longsword +6 1d8+4"]);
    expect(attacks(anvil, ["magicIntelligence"], [longsword])).toEqual(["Longsword +4 1d8+2"]);
    expect(attacks({ ...anvil, str: 18 }, ["magicIntelligence"], [plusOne])).toEqual(["Longsword +7 1d8+5"]);
  });

  test("a weapon is magic by its rarity, its attunement or its own attack bonus", () => {
    const usesInt = (row: PcInventoryRow) => attacks(anvil, ["magicIntelligence"], [row])[0].startsWith("Longsword +5");
    expect(["none", "unknown", "common", "unknown (magic)", "artifact"].map(rarity => usesInt(magic(rarity)))).toEqual([false, false, true, true, true]);
    expect(usesInt({ ...magic("none"), rules: { ...magic("none").rules, requiresAttunement: true } })).toBe(true);
    expect(attacks(anvil, ["magicIntelligence"], [magic("none", [{ kind: "attack", attackBonus: 1 }])])).toEqual(["Longsword +6 1d8+3"]);
  });
});

test("Revenant Blade gives Finesse to a double-bladed scimitar, also a magic or renamed one, and to no other weapon", () => {
  const blade = weapon("Double-Bladed Scimitar", "martial", ["special", "Two-Handed"], { dice: "2d4" });
  const vex = { str: 10, dex: 16 };
  expect(attacks(vex, ["revenantBlade"], [blade])).toEqual(["Double-Bladed Scimitar +5 2d4+3"]);
  expect(attacks(vex, ["revenantBlade"], [{ ...blade, name: "Kin" }])).toEqual(["Kin +5 2d4+3"]);
  expect(attacks({ str: 16, dex: 10 }, ["revenantBlade"], [blade])).toEqual(["Double-Bladed Scimitar +5 2d4+3"]);
  expect(attacks(vex, ["revenantBlade"], [weapon("Greatsword", "martial", ["Heavy", "Two-Handed"], { dice: "2d6" })])).toEqual(["Greatsword +2 2d6"]);
});

const javelins = weapon("Javelin", "simple", ["Thrown"], { quantity: 5, weapon: { range: "30/120" } });
const dart = weapon("Dart", "simple", ["Finesse", "Thrown"], { category: "ranged weapon", dice: "1d4" });
const greatsword = weapon("Greatsword", "martial", ["Heavy", "Two-Handed"], { dice: "2d6" });

describe("fighting styles", () => {
  test("Archery adds 2 to the attack roll of ranged weapons alone, once with two printings of it", () => {
    const bryn = { str: 14, dex: 14 };
    expect(attacks(bryn, ["archery"], [longbow, longsword, javelins])).toEqual(["Longbow +6 1d8+2", "Longsword +4 1d8+2", "Javelin +4 1d6+2"]);
    expect(attacks({ dex: 17 }, ["archery"], [longbow, shortsword])).toEqual(["Longbow +7 1d8+3", "Shortsword +5 1d6+3"]);
    expect(attacks(bryn, [feature(["archery"], "PHB"), feature(["archery"], "XPHB")], [longbow])).toEqual(["Longbow +6 1d8+2"]);
    expect(attacks(bryn, ["archery"], [weapon("+1 Longbow", "martial", ["Two-Handed"], { category: "ranged weapon", dice: "1d8", effects: [{ kind: "attack", attackBonus: 1, damageBonus: 1 }] })]))
      .toEqual(["+1 Longbow +7 1d8+3"]);
  });

  test("Dueling adds 2 damage to one melee weapon in one hand, with a shield or without", () => {
    const bryn = { str: 16, dex: 10 };
    const NOTE = "Two-handed: 1d10, without the +2 for one hand";
    expect(attacks(bryn, ["dueling"], [longsword, shield], {}, { notes: true })).toEqual([`Longsword +5 1d8+5; ${NOTE}`]);
    expect(attacks(bryn, ["dueling"], [longsword, { ...longbow, equipped: undefined }])).toEqual(["Longsword +5 1d8+5"]);
    expect(attacks(bryn, ["dueling"], [longsword, shortsword], {}, { notes: true })).toEqual(["Longsword +5 1d8+3; Two-handed: 1d10", "Shortsword +5 1d6+3"]);
    expect(attacks(bryn, ["dueling"], [greatsword])).toEqual(["Greatsword +5 2d6+3"]);
    expect(attacks(bryn, ["dueling"], [dart])).toEqual(["Dart +2 1d4"]);
    expect(attacks(bryn, ["dueling"], [{ ...shortsword, quantity: 2 }])).toEqual(["Shortsword +5 1d6+3"]);
    expect(attacks(bryn, ["dueling"], [javelins])).toEqual(["Javelin +5 1d6+5"]);
  });

  test("Thrown Weapon Fighting is a note on a melee weapon and part of a dart's damage", () => {
    const bryn = { str: 16, dex: 14 };
    expect(attacks(bryn, ["thrownWeapon"], [javelins, spear, longsword, dart, longbow], {}, { notes: true })).toEqual([
      "Javelin +5 1d6+3; Thrown: +2 damage", "Spear +5 1d6+3; Two-handed: 1d8. Thrown: +2 damage", "Longsword +5 1d8+3; Two-handed: 1d10",
      "Dart +4 1d4+4", "Longbow +4 1d8+2",
    ]);
  });
});

test("Aura of Hate adds Charisma, at least 1, to melee weapon damage alone", () => {
  expect(attacks({ str: 16, cha: 18 }, ["auraOfHate"], [longsword, longbow])).toEqual(["Longsword +5 1d8+7", "Longbow +2 1d8"]);
  expect(attacks({ str: 16, cha: 8 }, ["auraOfHate"], [greatsword])).toEqual(["Greatsword +5 2d6+4"]);
});

test("training with firearms covers what a record loads with bullets or energy cells, whatever its name, and no other weapon", () => {
  const trained = (properties: string[], weapons: string[]) => attacks({ dex: 16 }, [], [weapon("Boomstick", "martial", properties, { category: "ranged weapon", dice: "1d10" })],
    { training: { ...initialPcBuild({ abilityScores: {} } as DnD5eEntityDetails).training, weapons } })[0] === "Boomstick +5 1d10+3";
  const gunner = ["Simple", "Firearms"];
  expect(["firearm bullet", "renaissance bullet", "modern bullet", "energy cell"].map(ammunition => trained([`Ammunition (${ammunition})`, "Loading"], gunner))).toEqual([true, true, true, true]);
  expect([trained(["Ammunition (firearm bullet)"], ["Simple"]), trained(["Ammunition (sling bullet)"], gunner), trained(["Ammunition (bolt)"], gunner)])
    .toEqual([false, false, false]);
});

test("a rule the sheet does not know counts for nothing", () => {
  expect(attacks({ str: 8, dex: 16 }, ["toString" as PcWeaponRule, "" as PcWeaponRule], [spear])).toEqual(["Spear +1 1d6-1"]);
});

// Pact of the Blade (XPHB p156, PHB p107) and Improved Pact Weapon (XGE p57), on the marked attack only.
describe("the marked pact weapon", () => {
  const sol = { str: 8, dex: 14, cha: 18 };
  /** An attack as added from the sheet's suggestion, before any mark. */
  const added = (row: PcInventoryRow, ability: PcAbility = "str"): PcAttack => ({
    id: `item:${row.rowId}` as PcAttack["id"], name: row.name, timing: "action",
    roll: { kind: "attack", ability, proficient: false }, damage: [{ type: "slashing", dice: { count: 1, sides: 8 }, ability }],
  });
  const marked = (row: PcInventoryRow) => ({ attacks: [added(row)], pactWeaponId: `item:${row.rowId}` as PcAttack["id"], training: { ...initialPcBuild(entityOf(sol)).training, weapons: ["Daggers"] } });

  /** Each stored attack as `+4 1d8+2` on a level 1 character, and whether the sheet offers the mark. */
  const sheetOf = (rules: PcWeaponRule[], rows: PcInventoryRow[], change: Partial<PcBuild>, scores: Partial<Record<PcAbility, number>> = sol) => {
    const entity = entityOf(scores);
    const build: PcBuild = { ...initialPcBuild(entity), features: rules.map(rule => feature([rule])), ...change };
    const calculated = calculatePcSheet(entity, build, initialPcPlayState(), rows);
    expect(build.attacks).toEqual(change.attacks);
    return {
      offered: calculated.pactWeapon !== undefined,
      attacks: calculated.attacks.map(({ rollValue, damageValues }) => `${Number(rollValue) < 0 ? "" : "+"}${rollValue} ${damageValues[0].expression}`),
    };
  };
  const plusOne = weapon("Longsword", "martial", ["Versatile"], { effects: [{ kind: "attack", attackBonus: 1, damageBonus: 1 }] });

  test("2024: proficient, and Charisma where it is higher than the weapon's own ability", () => {
    expect(sheetOf(["pactBlade"], [longsword], marked(longsword))).toEqual({ offered: true, attacks: ["+6 1d8+4"] });
    expect(sheetOf(["pactBlade"], [longsword], marked(longsword), { str: 18, cha: 8 }).attacks).toEqual(["+6 1d8+4"]);
  });

  test("2014: proficient, without Charisma", () => {
    expect(sheetOf(["pactBlade2014"], [longsword], marked(longsword)).attacks).toEqual(["+1 1d8-1"]);
  });

  test("Improved Pact Weapon adds 1, never on top of the weapon's own bonus", () => {
    expect(sheetOf(["pactBlade2014", "improvedPactWeapon"], [longsword], marked(longsword)).attacks).toEqual(["+2 1d8"]);
    expect(sheetOf(["pactBlade", "improvedPactWeapon"], [plusOne], marked(plusOne)).attacks).toEqual(["+6 1d8+4"]);
  });

  test("an item whose rules cannot be read keeps the bonus stored from it, without Improved Pact Weapon's", () => {
    const stored = added(plusOne);
    const attacks: PcAttack[] = [{ ...stored, roll: { ...stored.roll, adjustment: 1 } as PcAttack["roll"], damage: [{ ...stored.damage[0]!, flat: 1 }] }];
    expect(sheetOf(["pactBlade2014", "improvedPactWeapon"], [{ ...plusOne, rules: undefined }], { ...marked(plusOne), attacks }).attacks).toEqual(["+2 1d8"]);
  });

  test("no mark, an unequipped weapon or no feature leaves the stored attack's own numbers", () => {
    const plain = ["-1 1d8-1"];
    expect(sheetOf(["pactBlade"], [longsword], { ...marked(longsword), pactWeaponId: undefined }).attacks).toEqual(plain);
    expect(sheetOf(["pactBlade"], [{ ...longsword, equipped: false }], marked(longsword)).attacks).toEqual(plain);
    expect(sheetOf([], [longsword], marked(longsword))).toEqual({ offered: false, attacks: plain });
  });

  test("a finesse or Monk ability competes once, and the player's own ability and total win", () => {
    const rapier = weapon("Rapier", "martial", ["Finesse"]);
    expect(sheetOf(["pactBlade", "monk2024"], [rapier], marked(rapier), { str: 10, dex: 18, cha: 16 }).attacks).toEqual(["+6 1d8+4"]);
    const own = (roll: Partial<Extract<PcAttack["roll"], { kind: "attack" }>>, ability: PcAbility = "str") => {
      const attack = added(longsword, ability);
      return { ...marked(longsword), attacks: [{ ...attack, roll: { ...attack.roll, ...roll } as PcAttack["roll"] }] };
    };
    expect(sheetOf(["pactBlade"], [longsword], own({}, "int")).attacks).toEqual(["+2 1d8"]);
    // A stored Strength or Dexterity is the sheet's own, though this weapon cannot use it now.
    expect(sheetOf(["pactBlade"], [longsword], own({}, "dex")).attacks).toEqual(["+6 1d8+4"]);
    expect(sheetOf(["pactBlade"], [longsword], own({ override: 9 })).attacks).toEqual(["+9 1d8+4"]);
  });
});
