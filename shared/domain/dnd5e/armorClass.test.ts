import { describe, expect, test } from "vitest";
import { armorClass, TYPED_ON_SHEET, UNARMORED, type ArmorQuestion, type ArmorReason } from "./armorClass.js";
import { statChangeTexts, validStatChanges, type ArmorAdd, type ArmorBase, type ChangeAmount, type StatChange } from "./statChange.js";

const add = (amount: ChangeAmount, more: Partial<ArmorAdd> = {}): ArmorAdd => ({ kind: "add", to: "ac", amount, ...more });
const base = (value: number, abilities: ArmorBase["abilities"] = ["dex"], more: Partial<ArmorBase> = {}): ArmorBase => ({ kind: "base", to: "ac", base: value, abilities, ...more });

const armor = (source: string, value: number, dexCap?: number, magic = 0): ArmorReason => ({
  source, id: source, worn: "armor", rows: [dexCap === 0 ? base(value, []) : base(value, ["dex"], dexCap ? { dexCap } : {}), ...magic ? [add(magic)] : []],
});
const mail = armor("Chain mail", 16, 0);
const shield = (magic = 0): ArmorReason => ({ source: magic ? `Shield +${magic}` : "Shield", worn: "shield", rows: [add(2 + magic)] });
const spell = (source: string, ...rows: StatChange[]): ArmorReason => ({ source, id: source, running: true, rows });
const shieldSpell = spell("Shield", add(5)), faith = spell("Shield of Faith", add(2));
const mageArmor = spell("Mage Armor", base(13, ["dex"], { needs: "noArmor" })), barkskin = spell("Barkskin", { kind: "atLeast", to: "ac", amount: 17 });

const ABILITIES = { str: 3, dex: 2, con: 2, int: 0, wis: 1, cha: 3, proficiency: 3 };
/** Strength 16, Dexterity 14, Constitution 14, Wisdom 12, Charisma 16 at level 5, in what the reasons say is worn. */
function ask(reasons: ArmorReason[], { own, abilities, ...more }: Partial<Omit<ArmorQuestion, "own">> & { own?: ArmorQuestion["own"]; abilities?: Partial<typeof ABILITIES> } = {}) {
  const numbers = { ...ABILITIES, ...abilities };
  const armored = reasons.some(reason => reason.worn === "armor");
  return armorClass({
    own: own ?? { source: UNARMORED, total: armored ? -Infinity : 10 + numbers.dex }, reasons,
    worn: { armor: new Set(armored ? ["other"] : []), shield: reasons.some(reason => reason.worn === "shield") },
    number: of => numbers[of], ...more,
  }).card;
}
const total = (...input: Parameters<typeof ask>) => ask(...input).total;

describe("Armor Class", () => {
  test.each<[string, ArmorReason[], number]>([
    ["nothing worn", [], 12],
    ["the spell Shield and a real shield both count", [mail, shield(), shieldSpell], 23],
    ["the spell ends and the number is right again", [mail, shield()], 18],
    ["Shield and Shield of Faith are two spells", [mail, shieldSpell, faith], 23],
    ["of two shields the better", [mail, shield(), shield(1)], 19],
    ["+3 leather wins over a chain shirt", [armor("Leather +3", 11, undefined, 3), armor("Chain shirt", 13, 2)], 16],
    ["Mage Armor without armor", [mageArmor], 15],
    ["Mage Armor does nothing under armor", [mail, mageArmor], 16],
    ["Mage Armor does nothing under +3 leather, which keeps its own +3", [armor("Leather +3", 11, undefined, 3), mageArmor], 16],
    ["Barkskin lifts a low total", [barkskin], 17],
    ["Barkskin leaves a higher total alone", [mail, shield(), barkskin], 18],
    ["a ring adds to armor", [mail, { source: "Ring of Protection", id: "ring", rows: [add(1)] }], 17],
    ["cover from two spells: the better one", [mail, spell("Fizban's Platinum Shield", add(2, { group: "cover" })), spell("Holy Star of Mystra", add(5, { group: "cover" }))], 21],
    ["Bracers of Defense give nothing in chain mail", [mail, { source: "Bracers of Defense", rows: [add(2, { needs: "noArmorOrShield" })] }], 16],
    ["Bracers of Defense give nothing with a shield", [shield(), { source: "Bracers of Defense", rows: [add(2, { needs: "noArmorOrShield" })] }], 14],
    ["Slow takes away", [mail, spell("Slow", add(-2))], 14],
  ])("%s", (_, reasons, expected) => expect(total(reasons)).toBe(expected));

  test("the same spell twice counts once, and the card says so", () => {
    expect(ask([mail, shieldSpell, { ...shieldSpell }])).toMatchObject({ total: 21, counts: [{ source: "Shield", amount: 5 }], lost: [{ source: "Shield", why: "counts once" }] });
  });

  test("+3 leather loses to plate and takes its +3 along", () => {
    expect(ask([armor("Leather +3", 11, undefined, 3), armor("Plate", 18, 0)])).toMatchObject({
      total: 18, base: { source: "Plate", total: 18 }, counts: [], lost: [{ source: "Leather +3", why: "16, and Plate gives 18" }],
    });
  });

  test("medium armor takes Dexterity up to its limit, and a low Dexterity whole", () => {
    expect(total([armor("Half plate", 15, 2)], { abilities: { dex: 4 } })).toBe(17);
    expect(total([armor("Half plate", 15, 2)], { abilities: { dex: -1 } })).toBe(14);
  });

  test("a Monk who takes up a shield while Mage Armor runs goes from their own 16 to Mage Armor and the shield", () => {
    const monk = { source: "Unarmored Defense", total: 16 };
    expect(ask([mageArmor], { own: monk, abilities: { wis: 4 } })).toMatchObject({ total: 16, base: monk });
    expect(ask([mageArmor, shield()], { abilities: { wis: 4 } })).toMatchObject({ total: 17, base: { source: "Mage Armor", total: 15 } });
  });

  test("a hidden source has no name", () => {
    expect(ask([mail, { ...faith, source: "Something" }]).counts).toEqual([{ source: "Something", amount: 2 }]);
  });

  test("a number of the holder, with its minimum", () => {
    const bladesong = spell("Bladesong", add({ of: "int", atLeast: 1 }));
    expect([total([bladesong]), total([bladesong], { abilities: { int: 4 } })]).toEqual([13, 16]);
  });

  test("what only the table can judge stands beside the total and is not in it", () => {
    const card = ask([mail, { source: "Defensive Duelist", rows: [add({ of: "proficiency" }, { when: "against melee attacks" })] },
      { source: "Defender", rows: [add({ ask: "what is moved from the attack bonus" })] }]);
    expect(card).toMatchObject({ total: 16, counts: [], calls: [
      { source: "Defensive Duelist", amount: 3, when: "against melee attacks" }, { source: "Defender", when: "plus what is moved from the attack bonus" },
    ] });
  });
});

describe("Typed Armor Class", () => {
  test("a lasting total stands for all that the sheet knows, and the board adds to it", () => {
    const ring: ArmorReason = { source: "Ring of Protection", rows: [add(1)] };
    expect(ask([mail, shield(), ring, shieldSpell], { typed: { lasting: 17 } })).toMatchObject({
      total: 22, base: { source: TYPED_ON_SHEET, total: 17 }, counts: [{ source: "Shield", amount: 5 }],
    });
  });

  test("Mage Armor replaces a lasting total only where it is higher with what the sheet adds", () => {
    const ring: ArmorReason = { source: "Ring of Protection", rows: [add(1)] };
    expect(ask([mageArmor, ring, faith], { typed: { lasting: 15 } })).toMatchObject({ total: 18, base: { source: "Mage Armor", total: 15 } });
    expect(ask([mageArmor, ring, faith], { typed: { lasting: 16 } })).toMatchObject({ total: 18, base: { source: TYPED_ON_SHEET, total: 16 } });
  });

  test("a minimum of the sheet does not lift a lasting total, and one on the board does", () => {
    const robe: ArmorReason = { source: "Old robe", rows: [{ kind: "atLeast", to: "ac", amount: 18 }] };
    expect(ask([robe], { typed: { lasting: 15 } })).toMatchObject({ total: 15, lost: [{ source: "Old robe", why: "the typed total stands for it" }] });
    expect(ask([robe, barkskin], { typed: { lasting: 15 } })).toMatchObject({ total: 17, counts: [{ source: "Barkskin", amount: 2 }] });
  });

  test("a total typed for this fight wins, and the calculated one stays visible", () => {
    expect(ask([mail, shieldSpell], { typed: { fight: 19 } })).toMatchObject({ total: 19, typed: 19, calculated: 21 });
  });
});

describe("Stat change rows", () => {
  test.each<[string, StatChange]>([
    ["a plain number", add(-2)], ["half the Proficiency Bonus", add({ of: "proficiency", times: 0.5 })],
    ["a nearby addition", add(1, { reach: 10 })], ["a roll taken away", add({ ask: "the d6", subtract: true })],
    ["a die that the table rolls", add({ ask: "the d6" }, { when: "until your next turn" })],
    ["a base", base(13, ["dex"], { needs: "noArmor" })], ["a minimum", { kind: "atLeast", to: "ac", amount: 17 }],
  ])("%s is a row", (_, row) => expect(validStatChanges([row])).toBe(true));

  test.each<[string, unknown[]]>([
    ["nothing added", [add(0)]], ["the same row twice", [add(1), add(1)]], ["a need nobody knows", [{ ...add(1), needs: "boots" }]],
    ["another number of the sheet", [{ ...add(1), to: "weight" }]], ["a limit on no ability", [base(16, [], { dexCap: 2 })]],
    ["a text that would end a stored mark", [add(1, { when: "a|b" })]], ["an unknown field", [{ ...add(1), range: 10 }]],
    ["no reach", [add(1, { reach: 0 })]], ["an invalid sign", [{ ...add(1), amount: { ask: "the d6", subtract: 1 } }]],
  ])("%s is refused", (_, rows) => expect(validStatChanges(rows)).toBe(false));

  test("rows read as words", () => {
    expect(statChangeTexts([add(2), add(-2), base(13, ["dex"], { needs: "noArmor" }), { kind: "atLeast", to: "ac", amount: 17 }, add(1, { needs: "armor" }), { kind: "defense", mode: "resist", value: "fire" }]))
      .toEqual(["AC +2", "AC −2", "AC 13 + Dex without armor", "AC at least 17", "AC +1 while wearing armor", "Resistance to Fire damage"]);
  });
});
