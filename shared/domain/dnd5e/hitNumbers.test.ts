import { describe, expect, test } from "vitest";
import { attackNumber, damageNumbers, settledHit, type HitQuestion, type HitReason } from "./hitNumbers.js";
import { statChangeTexts, validStatChanges, type HitAmount, type HitChange, type StatChange } from "./statChange.js";

type More = Omit<Partial<HitChange>, "kind" | "to" | "amount">;
const attack = (amount: HitAmount, more: More = {}): HitChange => ({ kind: "add", to: "attack", amount, ...more });
const damage = (amount: HitAmount, more: More = {}): HitChange => ({ kind: "add", to: "damage", amount, ...more });
const d = (count: number, sides: number) => ({ count, sides });
const mine: More = { only: { with: ["this"] } };

const sword: HitReason = { source: "Longsword +1", id: "item:1", attack: "longsword", rows: [attack(1, mine), damage(1, mine)] };
const spell = (source: string, rows: StatChange[], more: Partial<HitReason> = {}): HitReason => ({ source, id: source, running: true, rows, ...more });
const bless = spell("Bless", [attack(d(1, 4))]), bane = spell("Bane", [attack(d(-1, 4))]);
const elemental = spell("Elemental Weapon", [attack(1, mine), damage(d(1, 4), { type: "fire", ...mine })], { attack: "longsword" });
const tongue: HitReason = { source: "Flame Tongue", attack: "longsword", rows: [damage(d(2, 6), { type: "fire", ...mine, when: "while ablaze" })] };
const rage = spell("Rage", [damage({ printed: true }, { only: { with: ["meleeWeapon", "rangedWeapon", "unarmed"], abilities: ["str"] } })], { printed: 2 });
const hex = spell("Hex", [damage(d(1, 6), { type: "necrotic", of: "caster" })], { on: { id: 7, name: "Enemy mage" } });

const NUMBERS = { str: 3, dex: 2, con: 2, int: 0, wis: 1, cha: 3, proficiency: 3, classLevel: 5 };
const longsword: HitQuestion["attack"] = { id: "longsword", with: ["meleeWeapon"], abilities: ["str"] };
const dagger = { ...longsword, id: "dagger" }, bow = { id: "bow", with: ["rangedWeapon" as const], abilities: ["dex" as const] };
const own = { dice: [d(1, 8)], flat: 3, type: "slashing" };
const ask = (reasons: HitReason[], more: Partial<HitQuestion> = {}): HitQuestion => ({ attack: longsword, reasons, number: of => NUMBERS[of], ...more });
const hits = (reasons: HitReason[], more?: Partial<HitQuestion>) => attackNumber(6, ask(reasons, more));
const deals = (reasons: HitReason[], more?: Partial<HitQuestion>, parts = [own]) => damageNumbers(parts, ask(reasons, more));

describe("attack", () => {
  test("a +1 sword helps itself only", () => {
    expect(hits([sword]).total).toBe(7);
    expect(hits([sword], { attack: dagger })).toEqual({ total: 6, dice: [], counts: [], calls: [], lost: [] });
  });
  test("Bless is a die beside the number, and so is Bane", () => {
    expect(hits([sword, bless])).toMatchObject({ total: 7, dice: [d(1, 4)], counts: [{ source: "Longsword +1", amount: 1 }, { source: "Bless", amount: d(1, 4) }] });
    expect(hits([bless, bane]).dice).toEqual([d(1, 4), d(-1, 4)]);
  });
  test("the same spell twice counts once, the stronger", () => {
    expect(hits([bless, { ...bless }])).toMatchObject({ dice: [d(1, 4)], lost: [{ source: "Bless", why: "counts once" }] });
    const magic = (n: number) => spell("Magic Weapon", [attack(n, mine)], { attack: "longsword" });
    expect(hits([magic(1), magic(2)])).toMatchObject({ total: 8, lost: [{ source: "Magic Weapon", why: "a stronger one counts" }] });
  });
  test("a typed number stands for what the sheet knows, and the board adds to it", () => {
    expect(hits([sword, bless], { attack: { ...longsword, typed: "total" } })).toMatchObject({ total: 6, dice: [d(1, 4)], lost: [{ source: "Longsword +1", why: "the typed number stands for it" }] });
  });
});

describe("damage", () => {
  test("Elemental Weapon on a +1 sword: +1 and a part of its own", () => {
    expect(hits([sword, elemental]).total).toBe(8);
    expect(deals([sword, elemental]).parts).toEqual([{ dice: [d(1, 8)], flat: 4, type: "slashing" }, { dice: [d(1, 4)], flat: 0, type: "fire" }]);
  });
  test("a weapon spell without its weapon is a quiet line on weapons, and nothing on a spell", () => {
    const open = { ...elemental, attack: undefined };
    expect(deals([open])).toMatchObject({ parts: [own], calls: [{ source: "Elemental Weapon", amount: d(1, 4), type: "fire", when: "with this weapon" }] });
    expect(deals([open], { attack: { id: "bolt", with: ["rangedSpell"], abilities: ["cha"] } }).calls).toEqual([]);
  });
  test("a condition is a quiet line, and a tick makes it count this time", () => {
    const { parts, calls } = deals([tongue]);
    expect(parts).toEqual([own]);
    expect(calls).toMatchObject([{ source: "Flame Tongue", amount: d(2, 6), type: "fire", when: "while ablaze" }]);
    expect(deals([tongue], { ticked: new Set([calls[0].key]) })).toMatchObject({ parts: [own, { dice: [d(2, 6)], flat: 0, type: "fire" }], calls: [] });
  });
  test("two things of the same kind have lines of their own", () => {
    const { calls } = deals([tongue, { ...tongue }]);
    expect(new Set(calls.map(({ key }) => key)).size).toBe(2);
  });
  test("an extra without a type is more of the weapon's own, and one of its type joins it", () => {
    const vicious: HitReason = { source: "Vicious", attack: "longsword", rows: [damage(d(2, 6), mine)] };
    expect(deals([vicious]).parts).toEqual([{ dice: [d(1, 8), d(2, 6)], flat: 3, type: "slashing" }]);
    expect(deals([{ ...vicious, rows: [damage(d(1, 8), { type: "slashing" })] }]).parts).toHaveLength(1);
  });
  test("one of several types is a part that says which", () => {
    expect(deals([{ source: "Flail of Tiamat", rows: [damage(d(5, 4), { types: ["acid", "cold"] })] }]).parts[1]).toEqual({ dice: [d(5, 4)], flat: 0, types: ["acid", "cold"] });
  });
  test("Rage adds what its card says, to Strength only", () => {
    expect(deals([rage]).parts[0].flat).toBe(5);
    expect(deals([rage], { attack: { ...longsword, abilities: ["dex"] } })).toMatchObject({ parts: [own], calls: [] });
    expect(deals([rage], { attack: bow })).toMatchObject({ parts: [own], calls: [] });
  });
  test("an attack that does not say its ability or its kind gets a line, never a silent number", () => {
    const creature = { id: "Claw", with: ["meleeWeapon" as const, "meleeSpell" as const, "unarmed" as const], abilities: ["str" as const, "dex" as const] };
    expect(deals([rage], { attack: creature })).toMatchObject({ parts: [own], calls: [{ source: "Rage", amount: 2, when: "with a melee weapon, a ranged weapon, or an Unarmed Strike using Strength" }] });
    expect(deals([spell("Fount of Moonlight", [damage(d(2, 6), { type: "radiant", only: { with: ["meleeWeapon", "unarmed", "meleeSpell"] } })])], { attack: creature }).calls).toEqual([]);
  });
  test("a bonus for one damage type joins that part, and is nothing for another", () => {
    const ash: HitReason = { source: "Fernian ash", rows: [damage(1, { only: { with: ["spell"], types: ["fire"] } })] };
    const flame: HitQuestion["attack"] = { id: "strike", with: ["rangedSpell"], abilities: ["cha"] };
    expect(deals([ash], { attack: flame }, [own, { dice: [d(4, 6)], flat: 0, type: "fire" }]).parts.map(({ flat }) => flat)).toEqual([3, 1]);
    expect(deals([ash], { attack: flame })).toMatchObject({ parts: [own], calls: [] });
  });
});

describe("an effect on an enemy, for its caster", () => {
  test("is a line until that enemy is the target", () => {
    expect(deals([hex])).toMatchObject({ parts: [own], calls: [{ source: "Hex", when: "against Enemy mage" }] });
    expect(deals([hex], { target: 7 })).toMatchObject({ parts: [own, { dice: [d(1, 6)], flat: 0, type: "necrotic" }], calls: [] });
    expect(deals([hex], { target: 8 })).toMatchObject({ parts: [own], calls: [] });
  });
  test("says nothing about an enemy the reader may not know", () => {
    expect(deals([{ ...hex, on: { id: 7 } }])).toMatchObject({ parts: [own], calls: [] });
  });
  test("gives nothing to whoever has it, and its other rows nothing to the caster", () => {
    expect(deals([{ ...hex, on: undefined }])).toMatchObject({ parts: [own], calls: [] });
    expect(hits([{ ...bane, on: { id: 7, name: "Enemy mage" } }])).toMatchObject({ dice: [], calls: [] });
  });
});

describe("amounts", () => {
  const settle = (amount: HitAmount, holder = {}) => settledHit(amount, of => NUMBERS[of], holder);
  test("grow by slot and by class level", () => {
    const shroud: HitAmount = { by: "slot", steps: [[3, d(1, 8)], [5, d(2, 8)], [7, d(3, 8)], [9, d(4, 8)]] };
    expect([3, 4, 5, 9].map(slot => settle(shroud, { slot }))).toEqual([d(1, 8), d(1, 8), d(2, 8), d(4, 8)]);
    expect(settle({ by: "classLevel", steps: [[3, d(1, 4)], [11, d(1, 6)]] }, { classLevel: 12 })).toEqual(d(1, 6));
    expect(settle(shroud)).toBeUndefined();
  });
  test("take numbers of their holder, the class of the feature before the character", () => {
    expect(settle({ of: "classLevel", times: 0.5 }, { classLevel: 7 })).toBe(3);
    expect(settle({ of: "cha", atLeast: 1 })).toBe(3);
    expect(settle({ of: "int", atLeast: 1 })).toBe(1);
  });
  test("what somebody types is a line without a number until then", () => {
    const { calls } = deals([{ source: "Silvered", attack: "longsword", rows: [damage({ ask: "one more weapon die" }, { ...mine, when: "on a 20" })] }]);
    expect(calls).toEqual([{ key: expect.any(String), source: "Silvered", when: "plus one more weapon die, on a 20" }]);
  });
});

describe("rows", () => {
  test.each<[string, StatChange[]]>([
    ["Attack +1 with this weapon", [attack(1, mine)]],
    ["Attack −1d4", [attack(d(-1, 4))]],
    ["Damage +2d6 Fire with this weapon, while ablaze", [damage(d(2, 6), { type: "fire", ...mine, when: "while ablaze" })]],
    ["Damage +1d6 Necrotic for the caster", [damage(d(1, 6), { type: "necrotic", of: "caster" })]],
    ["Damage +5d4 Acid or Cold", [damage(d(5, 4), { types: ["acid", "cold"] })]],
    ["Damage +1 with a spell that deals Fire", [damage(1, { only: { with: ["spell"], types: ["fire"] } })]],
    ["Damage +1d4 from level 3 (+1d6 from level 11) Cold", [damage({ by: "classLevel", steps: [[3, d(1, 4)], [11, d(1, 6)]] }, { type: "cold" })]],
    ["Damage + half class level", [damage({ of: "classLevel", times: 0.5 })]],
    ["Attack + Charisma modifier (at least 1)", [attack({ of: "cha", atLeast: 1 })]],
  ])("%s", (text, rows) => {
    expect(validStatChanges(rows)).toBe(true);
    expect(statChangeTexts(rows)).toEqual([text]);
  });

  test.each<[string, unknown]>([
    ["an attack has no damage type", attack(1, { type: "fire" })],
    ["a type and a choice of types", damage(1, { type: "fire", types: ["fire", "cold"] })],
    ["a choice of one", damage(1, { types: ["fire"] })],
    ["an unknown type", damage(1, { type: "holy" })],
    ["nothing", damage(0)],
    ["no dice", damage(d(0, 6))],
    ["a seven-sided die", damage(d(1, 7))],
    ["a limit without a list", damage(1, { only: {} })],
    ["an empty list", damage(1, { only: { with: [] } })],
    ["steps out of order", damage({ by: "slot", steps: [[5, 2], [3, 1]] })],
    ["a slot of level 10", damage({ by: "slot", steps: [[10, 1]] })],
    ["a field of Armor Class", { ...damage(1), needs: "armor" }],
    ["a mark's end in its text", damage(1, { when: "a|b" })],
  ])("refuses %s", (_, row) => expect(validStatChanges([row])).toBe(false));
});
