import { weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { describe, expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { PcAbility, PcAttack, PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcUpdatedWeaponCopy } from "./pcItemEffects.js";
import { pcItemPickMark } from "./pcItemPicks.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import type { PcWeaponRule } from "./pcWeaponRules.js";

// An attack added from Gear holds the weapon alone. The sheet adds the fighting style and the item's bonuses when it is read.

type Scores = Partial<Record<PcAbility, number>>;
interface Shape { category?: "melee weapon" | "ranged weapon"; dice?: string; effects?: ItemEffect[]; attunement?: boolean; versatile?: string }

const weapon = (name: string, properties: string[], { category = "melee weapon", dice = "1d8", effects, attunement, versatile }: Shape = {}): PcInventoryRow => ({
  rowId: name, name, quantity: 1, equipped: true, itemId: 1 + [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0),
  rules: {
    category, ...(effects ? { effects } : {}), ...(attunement ? { requiresAttunement: true } : {}),
    weapon: { name, damage: { dice, type: "slashing", ...(versatile ? { versatileDice: versatile } : {}) }, weaponCategory: "martial", properties },
  },
});
const away = (row: PcInventoryRow): PcInventoryRow => ({ ...row, equipped: false });
const attuned = (row: PcInventoryRow): PcInventoryRow => ({ ...row, copy: { attuned: true } });
const bonus = (amount: number): ItemEffect[] => [...weaponBonus(amount)];

const longbow = weapon("Longbow", ["Ammunition (arrow)", "Heavy", "Two-Handed"], { category: "ranged weapon" });
const longsword = weapon("Longsword", ["Versatile"], { versatile: "1d10" });
const shortsword = weapon("Shortsword", ["Finesse", "Light"], { dice: "1d6" });
const dart = weapon("Dart", ["Finesse", "Thrown"], { category: "ranged weapon", dice: "1d4" });
const plusOne = weapon("Longsword", [], { effects: bonus(1) });
const doomhammer = weapon("Doomhammer", ["Heavy", "Two-Handed"], { dice: "2d6", effects: bonus(3), attunement: true });
const shield: PcInventoryRow = { rowId: "shield", name: "Shield", quantity: 1, equipped: true, rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] } };

const feature = (applied: string[], more: Partial<PcFeature> = {}): PcFeature => ({
  id: applied.join() as PcFeature["id"], name: "held", category: "class", choices: [], paragraphs: [], source: { name: applied.join(), applied }, ...more,
});
const holds = (...rules: PcWeaponRule[]) => rules.map(rule => feature([`effect.weapon=${rule}`]));

const entityOf = (scores: Scores): DnD5eEntityDetails => ({
  templateId: 1, name: "Ren", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 16, dex: 16, con: 10, int: 10, wis: 10, cha: 10, ...scores }, source: "homebrew", imported: false, locallyEdited: false,
});
const calculate = (features: PcFeature[], rows: PcInventoryRow[], change: Partial<PcBuild> = {}, scores: Scores = {}) => {
  const entity = entityOf(scores);
  return calculatePcSheet(entity, { ...initialPcBuild(entity), features, ...change }, initialPcPlayState(), rows);
};
/** What Add attack puts in the build. */
const add = (features: PcFeature[], rows: PcInventoryRow[], change: Partial<PcBuild> = {}, scores: Scores = {}): PcAttack => calculate(features, rows, change, scores)
  .suggestedAttacks[0].stored;
/** The first added attack as Play shows it on a level 1 character, `+5 1d8+3`. */
const play = (attack: PcAttack, features: PcFeature[], rows: PcInventoryRow[], change: Partial<PcBuild> = {}, scores: Scores = {}) => {
  const [{ rollValue, damageValues }] = calculate(features, rows, { attacks: [attack], ...change }, scores).attacks;
  return `${Number(rollValue) < 0 ? "" : "+"}${rollValue} ${damageValues[0].expression}`;
};
const own = (attack: PcAttack, adjustment: number, flat?: number): PcAttack => ({
  ...attack, roll: { ...attack.roll, adjustment } as PcAttack["roll"],
  damage: attack.damage.map((part, index) => index === 0 && flat !== undefined ? { ...part, flat } : part),
});

describe("fighting styles", () => {
  test("Archery reaches a bow added before it, and leaves one added with it", () => {
    const before = add([], [longbow]);
    expect([play(before, [], [longbow]), play(before, holds("archery"), [longbow])]).toEqual(["+5 1d8+3", "+7 1d8+3"]);
    const after = add(holds("archery"), [longbow]);
    expect([play(after, holds("archery"), [longbow]), play(after, [], [longbow])]).toEqual(["+7 1d8+3", "+5 1d8+3"]);
  });

  test("Dueling follows what is in the hands: a shield keeps it, a second weapon ends it", () => {
    const added = add(holds("dueling"), [longsword]);
    const shown = (...rows: PcInventoryRow[]) => play(added, holds("dueling"), rows);
    expect([shown(longsword), shown(longsword, shield), shown(longsword, shortsword), shown(longsword, away(shortsword))])
      .toEqual(["+5 1d8+5", "+5 1d8+5", "+5 1d8+3", "+5 1d8+5"]);
  });

  test("Thrown Weapon Fighting adds to a dart, and Aura of Hate to a melee weapon with the current Charisma", () => {
    const thrown = add([], [dart]);
    expect([play(thrown, [], [dart]), play(thrown, holds("thrownWeapon"), [dart])]).toEqual(["+5 1d4+3", "+5 1d4+5"]);
    const melee = add(holds("auraOfHate"), [longsword], {}, { cha: 18 });
    expect(play(melee, holds("auraOfHate"), [longsword], {}, { cha: 18 })).toBe("+5 1d8+7");
    expect(play(melee, holds("auraOfHate"), [longsword], {}, { cha: 14 })).toBe("+5 1d8+5");
    expect(play(melee, [], [longsword], {}, { cha: 18 })).toBe("+5 1d8+3");
  });

  test("the notes a style writes come and go, and the player's own words and the weapon's stay", () => {
    const notes = (attack: PcAttack, features: PcFeature[], rows: PcInventoryRow[]) => calculate(features, rows, { attacks: [attack] }).attacks[0].notes;
    const added = add(holds("dueling"), [longsword]);
    expect(notes(added, holds("dueling"), [longsword])).toBe("Two-handed: 1d10, without the +2 for one hand");
    expect(notes(added, [], [longsword])).toBe("Two-handed: 1d10");
    const mine = { ...added, notes: "Glows near orcs" };
    expect(notes(mine, holds("dueling"), [longsword])).toContain("Glows near orcs");
    expect(notes(mine, [], [longsword])).toBe("Glows near orcs");
  });
});

describe("the item's own bonus", () => {
  test("a +1 weapon counts it once, together with a style", () => {
    const added = add(holds("dueling"), [plusOne]);
    expect(play(added, holds("dueling"), [plusOne])).toBe("+6 1d8+6");
    expect(play(added, [], [plusOne])).toBe("+6 1d8+4");
  });

  test("a bonus that needs attunement ends with it and returns with it", () => {
    const added = add([], [attuned(doomhammer)]);
    expect([play(added, [], [attuned(doomhammer)]), play(added, [], [doomhammer]), play(added, [], [attuned(doomhammer)])]).toEqual(["+8 2d6+6", "+5 2d6+3", "+8 2d6+6"]);
  });

  test("damage that is no single die takes the bonus as well, and the player's own words for damage stay", () => {
    const odd = weapon("Odd blade", [], { dice: "1d8+1d4", effects: bonus(1) });
    const added = add([], [odd]);
    const shown = calculate([], [odd]).suggestedAttacks[0];
    expect(play(added, [], [odd])).toBe(`+${shown.rollValue} ${shown.damageValues[0].expression}`);
    const worded = { ...added, damage: [{ type: "slashing", expression: "as the smith says" }] };
    expect(play(worded, [], [odd])).toBe("+6 as the smith says");
  });
});

describe("a weapon that is not in hand", () => {
  test("put away, it shows what it would have if it were equipped now", () => {
    const bow = add(holds("archery"), [longbow]);
    expect(play(bow, holds("archery"), [away(longbow)])).toBe("+7 1d8+3");
    expect(play(bow, holds("archery"), [away(longbow), longsword])).toBe("+7 1d8+3");
    const sword = add([], [plusOne]);
    expect(play(sword, holds("dueling"), [away(plusOne)])).toBe("+6 1d8+6");
    // Drawn beside the shortsword it would be one of two.
    expect(play(sword, holds("dueling"), [away(plusOne), shortsword])).toBe("+6 1d8+4");
  });

  test("a required attunement still counts", () => {
    const added = add([], [attuned(doomhammer)]);
    expect([play(added, [], [away(attuned(doomhammer))]), play(added, [], [away(doomhammer)])]).toEqual(["+8 2d6+6", "+5 2d6+3"]);
  });

  test("gone from Gear, or without readable rules, it stays with the weapon's own numbers", () => {
    const added = add(holds("archery"), [longbow]);
    expect(play(added, holds("archery"), [])).toBe("+5 1d8+3");
    expect(play(added, holds("archery"), [{ ...longbow, rules: undefined }])).toBe("+5 1d8+3");
  });
});

describe("a Gear row linked to another item", () => {
  const relinked = (row: PcInventoryRow, to: PcInventoryRow): PcInventoryRow => ({ ...to, rowId: row.rowId, name: row.name });
  const plusOneBow: PcInventoryRow = { ...longbow, itemId: 900, rules: { ...longbow.rules, effects: bonus(1) } };

  test("the attack keeps the first weapon's own numbers, in hand and put away, and follows again when the link is back", () => {
    const held = holds("archery", "dueling");
    const added = add(held, [longsword]);
    const other = relinked(longsword, plusOneBow);
    expect([play(added, held, [longsword]), play(added, held, [other]), play(added, held, [away(other)]), play(added, held, [longsword])])
      .toEqual(["+5 1d8+5", "+5 1d8+3", "+5 1d8+3", "+5 1d8+5"]);
  });

  test("no mark or infusion of the row reaches the attack of the weapon that is gone, or is offered on it", () => {
    const infusion = feature([pcItemPickMark({ bond: "infusion", items: ["weapon"], bonus: { to: "weapon", amount: 1 } })], { itemRowId: "Longsword", id: "infusion" as PcFeature["id"] });
    infusion.source.catalogId = 7;
    const held = [infusion, ...holds("pactBlade")];
    const scores = { cha: 18 };
    const added = add(held, [longsword], {}, scores);
    const marked = { attacks: [added], pactWeaponId: added.id };
    expect(play(added, held, [longsword], marked, scores)).toBe("+7 1d8+5");
    const other = relinked(longsword, { ...shortsword, itemId: 901 });
    expect(play(added, held, [other], marked, scores)).toBe("+5 1d8+3");
    expect(calculate(held, [other], marked, scores).pactWeapon?.attackId).toBeUndefined();
  });

  test("a rename, an equip change and an edited catalog item keep following", () => {
    const added = add([], [longsword]);
    const edited = { ...longsword, name: "Old Faithful", notes: "Hums", rules: { ...longsword.rules, effects: bonus(2) } };
    expect([play(added, [], [edited]), play(added, [], [away(edited)])]).toEqual(["+7 1d8+5", "+7 1d8+5"]);
  });

  test("a readable weapon without a catalog link gives an attack with its complete numbers and no mark", () => {
    const loose = { ...plusOne, itemId: undefined };
    const added = add(holds("dueling"), [loose]);
    expect(added).not.toHaveProperty("followsItem");
    expect([play(added, holds("dueling"), [loose]), play(added, [], [])]).toEqual(["+6 1d8+6", "+6 1d8+6"]);
    // One that followed a linked item stays at its own numbers.
    expect(play(add([], [plusOne]), holds("dueling"), [loose])).toBe("+5 1d8+3");
  });

  test("Update attack adopts the replacement with its ability, type, range and properties, and keeps the player's own", () => {
    const held = holds("archery");
    const bow = { ...plusOneBow, rules: { ...plusOneBow.rules, weapon: { ...plusOneBow.rules!.weapon!, damage: { dice: "1d8", type: "piercing" }, range: "150/600 ft", mastery: ["Slow"] } } };
    const other = relinked(longsword, bow);
    const sword = { ...own(add(held, [longsword]), 1), name: "Mine", notes: "Hums", featureId: "f" as PcFeature["id"] };
    const updated = pcUpdatedWeaponCopy(sword, add(held, [other], {}, { dex: 18 }));
    expect(updated).toMatchObject({
      name: "Mine", notes: "Hums", featureId: "f", range: "150/600 ft", properties: bow.rules.weapon.properties, mastery: "Slow",
      roll: { ability: "dex", proficient: true }, damage: [{ type: "piercing", ability: "dex" }],
    });
    // 4 Dexterity, 2 proficiency, Archery and the bow's 1.
    expect(play(updated, held, [other], {}, { dex: 18 })).toBe("+9 1d8+5");
  });
});

describe("Update attack on a copy saved before attacks followed their item", () => {
  const complete = (attack: PcAttack, adjustment: number, flat?: number): PcAttack => ({ ...own(attack, adjustment, flat), followsItem: undefined });

  test("replaces the adjustment and the damage numbers alone", () => {
    const bow = add([], [longbow]);
    const base = complete(bow, 0);
    const fire: PcAttack = {
      ...base, range: "short", roll: { kind: "attack", ability: "str", proficient: false, adjustment: 4, override: 9 },
      damage: [{ ...base.damage[0], type: "fire", ability: "str", flat: 5 }, { type: "cold", dice: { count: 1, sides: 4 } }],
    };
    const updated = pcUpdatedWeaponCopy(fire, bow);
    expect(updated).toMatchObject({ range: "short", roll: { ability: "str", proficient: false, override: 9 }, damage: [{ type: "fire", ability: "str" }, fire.damage[1]] });
    expect([updated.roll, updated.damage[0]].some(part => "adjustment" in part || "flat" in part)).toBe(false);
    expect(play(updated, holds("archery"), [longbow])).toBe("+9 1d8+3");
  });

  test("damage the player left without an ability stays so, and damage in words takes the weapon's", () => {
    const bow = add([], [longbow]);
    const bare = { ...complete(bow, 2), damage: [{ type: "piercing", dice: { count: 1, sides: 6 } }] };
    expect(play(pcUpdatedWeaponCopy(bare, bow), [], [longbow])).toBe("+5 1d8");
    const worded = { ...bare, damage: [{ type: "piercing", expression: "1d8+3" }] };
    expect(play(pcUpdatedWeaponCopy(worded, bow), [], [longbow])).toBe("+5 1d8+3");
  });
});

test("damage dice written without a count keep a style that starts later or stays", () => {
  const blade = weapon("Blade", [], { dice: "d8" });
  const shown = calculate(holds("dueling"), [blade]).suggestedAttacks[0].damageValues[0].expression;
  expect([shown, play(add(holds("dueling"), [blade]), holds("dueling"), [blade])]).toEqual(["1d8+5", "+5 1d8+5"]);
  const pair = weapon("Pair", [], { dice: "d8+d4" });
  expect(play(add([], [pair]), holds("dueling"), [pair])).toBe("+5 d8+d4+5");
});

test("the player's own bonus and damage stay on top, and a fixed total stays fixed", () => {
  const added = own(add(holds("archery"), [longbow]), 1, 2);
  expect([play(added, holds("archery"), [longbow]), play(added, [], [longbow])]).toEqual(["+8 1d8+5", "+6 1d8+5"]);
  const fixed = { ...added, roll: { ...added.roll, override: 9 } as PcAttack["roll"] };
  expect(play(fixed, holds("archery"), [longbow])).toBe("+9 1d8+5");
});

test("a copy saved before attacks followed the sheet keeps its numbers whatever changes", () => {
  const copy: PcAttack = {
    id: "item:Longbow" as PcAttack["id"], name: "Longbow", timing: "action", roll: { kind: "attack", ability: "dex", proficient: true, adjustment: 2 },
    damage: [{ type: "piercing", dice: { count: 1, sides: 8 }, ability: "dex" }],
  };
  for (const [features, rows] of [[holds("archery"), [longbow]], [[], [longbow]], [holds("archery"), [away(longbow)]], [[], []]] as [PcFeature[], PcInventoryRow[]][]) {
    expect(play(copy, features, rows)).toBe("+7 1d8+3");
  }
});

test("a typed attack of a homebrew weapon without rules gets nothing from a style", () => {
  const heirloom: PcInventoryRow = { rowId: "heirloom", name: "Heirloom", quantity: 1, equipped: true };
  expect(calculate(holds("archery"), [heirloom]).suggestedAttacks).toEqual([]);
  const typed: PcAttack = { id: "attack-1" as PcAttack["id"], name: "Heirloom", timing: "action", roll: { kind: "attack", ability: "dex", proficient: true }, damage: [{ type: "piercing", dice: { count: 1, sides: 6 }, ability: "dex" }] };
  expect(play(typed, holds("archery", "dueling"), [heirloom])).toBe("+5 1d6+3");
});

describe("with the rules that already followed", () => {
  test("a pact weapon with Archery: Charisma, the style and the item's bonus once each", () => {
    const scores = { dex: 14, cha: 18 };
    const bow = { ...longbow, rules: { ...longbow.rules, effects: bonus(1) } };
    const held = holds("archery", "pactBlade", "improvedPactWeapon");
    const added = add(held, [bow], {}, scores);
    const marked = { pactWeaponId: added.id };
    // 4 Charisma, 2 proficiency, 2 Archery and the weapon's own 1, which leaves none for Improved Pact Weapon.
    expect(play(added, held, [bow], marked, scores)).toBe("+9 1d8+5");
    expect(play(added, held, [longbow], marked, scores)).toBe("+9 1d8+5");
    expect(play(added, held, [away(bow)], marked, scores)).toBe("+9 1d8+5");
    expect(play(added, holds("archery"), [bow], marked, scores)).toBe("+7 1d8+3");
  });

  test("a Monk weapon keeps Dexterity and its die beside a style, and loses both to a shield", () => {
    const monk = feature(["effect.weapon=monk2024", "effect.unarmed=monk2024"], { classId: "monk" as PcFeature["classId"] });
    const level = { classes: [{ id: "monk", origin: { name: "Monk" }, level: 11, hitDie: 8 }] } as unknown as Partial<PcBuild>;
    const scores = { str: 10, dex: 18 };
    const mace = { ...weapon("Mace", [], { dice: "1d6", effects: bonus(1) }) };
    const held = [monk, ...holds("dueling")];
    mace.rules!.weapon!.weaponCategory = "simple";
    const added = add(held, [mace], level, scores);
    expect(play(added, held, [mace], level, scores)).toBe("+9 1d10+7");
    expect(play(added, held, [away(mace)], level, scores)).toBe("+9 1d10+7");
    expect(play(added, held, [mace, shield], level, scores)).toBe("+5 1d6+3");
  });

  test("an infused weapon counts the infusion, its own bonus and the style once each, also while it is put away", () => {
    const infusion = feature([pcItemPickMark({ bond: "infusion", items: ["weapon"], bonus: { to: "weapon", amount: 1 } })], { itemRowId: "Longsword", id: "infusion" as PcFeature["id"] });
    infusion.source.catalogId = 7;
    const held = [infusion, ...holds("dueling")];
    const added = add(held, [plusOne]);
    expect(play(added, held, [plusOne])).toBe("+7 1d8+7");
    expect(play(added, held, [away(plusOne)])).toBe("+7 1d8+7");
    expect(play(added, holds("dueling"), [plusOne])).toBe("+6 1d8+6");
  });
});
