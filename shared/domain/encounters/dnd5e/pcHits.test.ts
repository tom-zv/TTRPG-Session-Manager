import { describe, expect, test } from "vitest";
import type { PcAttack, PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { weaponBonus, type HitChange } from "shared/domain/dnd5e/statChange.js";
import { leftPreset } from "shared/domain/dnd5e/leftEffect.js";
import { changeEffects } from "./combat/applications.js";
import { changesNow } from "./combat/changesNow.js";
import { normalizeEffects } from "./combat/legacyConditions.js";
import { normalizeRoster } from "./combat/roster.js";
import { state } from "./testSupport.js";
import { pcChangeMark } from "./pcVitals.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import type { DnD5eEntityDetails } from "./entity.js";

// Why an attack of the sheet has its numbers. The numbers themselves are in the tests of the weapon rules and the items.

const entity: DnD5eEntityDetails = {
  templateId: 1, name: "Ren", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 16, dex: 14, con: 10, int: 10, wis: 10, cha: 14 }, source: "homebrew", imported: false, locallyEdited: false,
};
let ids = 0;
const gear = (name: string, effects: ItemEffect[] = [], category: "melee weapon" | "ranged weapon" | "wondrous item" = "melee weapon"): PcInventoryRow => ({
  rowId: name, name, quantity: 1, equipped: true, itemId: ++ids,
  rules: { category, effects, ...(category !== "wondrous item" && { weapon: { name, damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial" } }) },
});
const holds = (...applied: string[]): PcFeature[] => applied.map(mark => ({
  id: mark as PcFeature["id"], name: "held", category: "class", choices: [], paragraphs: [], source: { name: "A gift", applied: [mark] },
}));
const calculate = (items: PcInventoryRow[], build: Partial<PcBuild> = {}) => calculatePcSheet(entity, { ...initialPcBuild(entity), ...build }, initialPcPlayState(), items);
const damage = (amount: HitChange["amount"], more: Partial<HitChange> = {}): HitChange => ({ kind: "add", to: "damage", amount, ...more });
const mine = { only: { with: ["this" as const] } };

const sword = gear("+1 Longsword", weaponBonus(1)), dagger = gear("Dagger");

describe("the card of an attack", () => {
  test("a +1 sword names itself on its own attack and nowhere else", () => {
    const [first, second] = calculate([sword, dagger]).suggestedAttacks;
    expect(first).toMatchObject({ rollValue: 6, attackCard: { counts: [{ source: "+1 Longsword", amount: 1 }] }, damageCard: { counts: [{ source: "+1 Longsword", amount: 1 }] } });
    expect(second.rollValue).toBe(5);
    expect(second).not.toHaveProperty("attackCard");
  });

  test("a style and Aura of Hate are named, each where it counts", () => {
    const items = [{ ...sword, equipped: false }, gear("Longbow", [], "ranged weapon")];
    const [bow] = calculate(items, { features: holds("effect.weapon=archery", "effect.weapon=auraOfHate") }).suggestedAttacks;
    expect(bow).toMatchObject({ rollValue: 2 + 2 + 2, attackCard: { counts: [{ source: "Archery", amount: 2 }] } });
    expect(bow).not.toHaveProperty("damageCard");
    expect(calculate([dagger], { features: holds("effect.weapon=auraOfHate", "effect.weapon=dueling") }).suggestedAttacks[0].damageCard?.counts)
      .toMatchObject([{ source: "Dueling", amount: 2 }, { source: "Aura of Hate", amount: 2 }]);
  });

  test("an older copy holds its bonus inside, and the card says that it counts once", () => {
    const stored = calculate([sword]).suggestedAttacks[0].stored;
    const older: PcAttack = { ...stored, roll: { kind: "attack", ability: "str", proficient: true, adjustment: 1 } };
    delete older.followsItem;
    const [read] = calculate([sword], { attacks: [older] }).attacks;
    expect(read).toMatchObject({ rollValue: 6, attackCard: { counts: [], lost: [{ source: "+1 Longsword", why: "the typed number stands for it" }] } });
    // The same for a bonus that is worked out, and not for a die, which no copy ever held.
    const hate = { attacks: [{ ...older, damage: [{ type: "slashing", dice: { count: 1, sides: 8 }, flat: 6 }] }], features: holds("effect.weapon=auraOfHate") };
    expect(calculate([sword], hate).attacks[0].damageValues).toMatchObject([{ expression: "1d8+6" }]);
    const blazing = { ...sword, rules: { ...sword.rules, effects: [...sword.rules!.effects!, { kind: "add" as const, to: "damage" as const, amount: { count: 2, sides: 6 }, type: "fire", only: { with: ["this" as const] } }] } };
    expect(calculate([blazing], hate).attacks[0].damageValues).toMatchObject([{ expression: "1d8+6" }, { expression: "2d6", type: "fire" }]);
    // What no copy ever held still counts on it, until a total is typed.
    const everywhere = { attacks: [older], features: holds(pcChangeMark({ kind: "add", to: "attack", amount: 2 })) };
    expect(calculate([sword], everywhere).attacks[0].rollValue).toBe(8);
    expect(calculate([sword], { ...everywhere, attacks: [{ ...older, roll: { kind: "attack", ability: "str", proficient: true, override: 9 } }] }).attacks[0].rollValue).toBe(9);
  });

  test("extra dice join the weapon's own damage or stand as a part of their own, and a condition stays a line", () => {
    const blade = gear("Blade", [damage({ count: 1, sides: 6 }, mine), damage({ count: 1, sides: 4 }, { ...mine, type: "fire" }), damage({ count: 2, sides: 6 }, { ...mine, type: "fire", when: "while ablaze" })]);
    const [attack] = calculate([blade]).suggestedAttacks;
    expect(attack.damageValues).toMatchObject([{ expression: "1d8+1d6+3", type: "slashing" }, { expression: "1d4", type: "fire" }]);
    expect(attack.damageCard?.calls).toMatchObject([{ source: "Blade", amount: { count: 2, sides: 6 }, type: "fire", when: "while ablaze" }]);
  });

  test("damage in words keeps its words and says that nothing is added", () => {
    const { stored } = calculate([sword]).suggestedAttacks[0];
    const [read] = calculate([sword], { attacks: [{ ...stored, damage: [{ type: "slashing", expression: "as the table says" }] }] }).attacks;
    expect(read.damageValues[0].expression).toBe("as the table says");
    expect(read.damageCard).toMatchObject({ counts: [], lost: [{ source: "+1 Longsword" }] });
  });

  test("an item that helps every weapon attack reaches the ones typed by hand as a line, and never a spell that only saves", () => {
    const bracers = gear("Bracers", [damage(2, { only: { with: ["rangedWeapon"] } })], "wondrous item");
    const typed: PcAttack = { id: "own" as PcAttack["id"], name: "Old bow", timing: "action", roll: { kind: "attack", ability: "dex", proficient: true }, damage: [{ type: "piercing", dice: { count: 1, sides: 8 }, ability: "dex" }] };
    const [bow] = calculate([bracers], { attacks: [typed] }).attacks;
    expect(bow.damageValues[0].expression).toBe("1d8+2");
    expect(bow.damageCard?.calls).toMatchObject([{ source: "Bracers", amount: 2, when: "with a ranged weapon" }]);
  });
});

describe("an effect on one weapon", () => {
  const start = normalizeRoster(state(4)), blade = { id: 5, name: "Elemental Weapon", concentration: true };
  const enchant = (type: string) => ({ name: type, key: type, rules: { changes: [...weaponBonus(1, 0), damage({ count: 1, sides: 4 }, { ...mine, type })] } });
  const put = (effects: ReturnType<typeof normalizeEffects>, source: number, type: string, row: PcInventoryRow) => changeEffects(effects, start, { type: "apply", source, part: { key: type, name: type },
    preset: leftPreset({ ...blade, category: "Spell" }, { duration: { kind: "manual" }, variants: ["fire", "cold"].map(enchant) }, type)!, targets: [{ instanceId: 1, attack: `item:${row.rowId}`, item: row.itemId }] })!;
  const sheetOf = (effects: ReturnType<typeof normalizeEffects>, items: PcInventoryRow[], attacks: PcAttack[] = []) =>
    calculatePcSheet(entity, { ...initialPcBuild(entity), attacks }, initialPcPlayState(), items, { board: { changes: changesNow(effects, 1) } });

  test("of two casts of one spell the later counts, whatever part of it each one is", () => {
    const longsword = gear("Longsword"), once = put(normalizeEffects(start), 0, "fire", longsword);
    const [attack] = sheetOf(put(once, 2, "cold", longsword), [longsword]).suggestedAttacks;
    expect(attack).toMatchObject({ rollValue: 6, damageValues: [{ expression: "1d8+3", type: "slashing" }, { expression: "1d4", type: "cold" }],
      attackCard: { lost: [{ source: "Elemental Weapon: fire", why: "counts once" }] } });
    const [other, twice] = sheetOf(put(once, 2, "cold", dagger), [longsword, dagger]).suggestedAttacks;
    expect([other, twice].map(({ rollValue, damageValues }) => [rollValue, damageValues[1].type])).toEqual([[6, "fire"], [6, "cold"]]);
  });

  test("does not follow its Gear row to another item, and a reader who may not know the item still has it", () => {
    const longsword = gear("Blade"), on = put(normalizeEffects(start), 0, "fire", longsword), [{ stored }] = calculate([longsword]).suggestedAttacks;
    const bonus = (items: PcInventoryRow[]) => sheetOf(on, items, [stored]).attacks[0].rollValue;
    const updated = (row: PcInventoryRow) => sheetOf(on, [row], [{ ...stored, followsItem: row.itemId }]).attacks[0].rollValue;
    const relinked = { ...longsword, itemId: dagger.itemId };
    expect([bonus([longsword]), updated(relinked), bonus([relinked]), bonus([])]).toEqual([6, 5, 5, 5]);
    expect(sheetOf(on, [{ ...longsword, itemId: undefined }]).suggestedAttacks[0].rollValue).toBe(6);
  });
});

test("what counts for melee attacks is a line on a weapon that can be thrown, and what counts for melee weapons is not", () => {
  const knife = { ...dagger, rules: { ...dagger.rules, weapon: { ...dagger.rules!.weapon!, properties: ["Finesse", "Thrown (Range 20/60)"] } } };
  const rage = (only: HitChange["only"]) => ({ features: holds(pcChangeMark(damage(2, { only }))) });
  const older = rage({ with: ["meleeWeapon", "unarmed"], abilities: ["str"], reach: "melee" }), newer = rage({ with: ["meleeWeapon", "rangedWeapon", "unarmed"], abilities: ["str"] });
  const read = (item: PcInventoryRow, build: Partial<PcBuild>) => {
    const [{ damageValues: [{ expression }], damageCard, stored }] = calculate([item], build).suggestedAttacks;
    expect(calculate([item], { ...build, attacks: [stored] }).attacks[0].damageValues[0].expression).toBe(expression);
    return [expression, damageCard?.calls.map(({ amount, when }) => [amount, when])];
  };
  expect(read(knife, older)).toEqual(["1d8+3", [[2, "as a melee attack"]]]);
  expect(read(sword, older)[0]).toBe("1d8+6");
  expect(read(knife, newer)).toEqual(["1d8+5", []]);
});

test("something worn that helps unarmed strikes gives the sheet the plain one to help, and only once", () => {
  const wraps = gear("+1 Wraps of Unarmed Power", weaponBonus(1).map(row => ({ ...row, only: { with: ["unarmed" as const] } })), "wondrous item");
  const strikes = (items: PcInventoryRow[], ...marks: string[]) => calculate(items, { features: holds(...marks) }).attacks.map(({ name, rollValue, damageValues }) => [name, rollValue, damageValues[0].expression]);
  expect(strikes([wraps])).toEqual([["Unarmed Strike", 6, "5"]]);
  expect(strikes([{ ...wraps, equipped: false }])).toEqual([]);
  expect(strikes([wraps], "effect.unarmed=talons4")).toEqual([["Talons", 6, "1d4+4"]]);
  expect(strikes([wraps], "effect.unarmed=tavernBrawler")).toEqual([["Unarmed Strike", 6, "1d4+4"]]);
});
