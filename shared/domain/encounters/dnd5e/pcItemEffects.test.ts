import { withCalls } from "shared/domain/dnd5e/rollNumbers.js";
import { pcDc } from "./pcDc.js";
import { spellAttackBonus, weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { describe, expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { PcArmorId, PcBuild, PcFeatureId, PcSpellSourceId, PcClass, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { initialPcBuild, initialPcPlayState, calculatePcSheet } from "./pcSheet.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 15,
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 12, cha: 8 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
  resistances: [{ damageType: "cold", conditionNote: "while raging" }],
};
const wizard: PcClass = { id: "w" as PcClass["id"], origin: { name: "Wizard" }, level: 5, hitDie: 6, rules: { spellcasting: { progression: "full", preparation: "prepared", ability: "int" } } };

/** A build that derives its Armor Class. */
const derived: PcBuild = { ...initialPcBuild(entity), classes: [wizard], armor: { options: [], manual: null } };

const worn = (name: string, effects: ItemEffect[], more: Partial<PcInventoryRow> = {}): PcInventoryRow =>
  ({ rowId: name, name, quantity: 1, equipped: true, ...more, rules: { effects, ...more.rules } });

const calculate = (items: PcInventoryRow[], build = derived) => calculatePcSheet(entity, build, initialPcPlayState(), items);

const acBonus = (value: number): ItemEffect => ({ kind: "add", to: "ac", amount: value });
const acBase = (value: number, dexCap?: number): ItemEffect => ({ kind: "base", to: "ac", base: value, abilities: dexCap === 0 ? [] : ["dex"], ...(dexCap ? { dexCap } : {}) });
const shield = (name: string, value: number) => worn(name, [acBonus(value)], { rules: { category: "shield" } });

describe("Armor Class", () => {
  test("armor, one shield and other bonuses add up, and each item is named", () => {
    const { ac, itemModifiers } = calculate([worn("Half plate", [acBase(15, 2)]), shield("Shield", 2), worn("Ring", [acBonus(1)])]);
    expect(ac.total).toBe(20);
    expect(itemModifiers.map(modifier => modifier.item)).toEqual(["Half plate", "Shield", "Ring"]);
  });

  test("heavy armor ignores Dexterity, the better armor and shield count, and the rest is marked overruled", () => {
    const { ac, itemModifiers } = calculate([
      worn("Leather", [acBase(11)]), worn("Plate", [acBase(18, 0)]), shield("Shield", 2), shield("Shield +1", 3),
    ]);
    expect(ac.total).toBe(21);
    expect(itemModifiers.filter(modifier => modifier.overruled).map(modifier => modifier.item)).toEqual(["Leather", "Shield"]);
  });

  test("magic armor counts with its own bonus, which is lost with the armor", () => {
    const leather = worn("+3 Leather", [acBase(11), acBonus(3)]);
    expect(calculate([leather, worn("Chain shirt", [acBase(13, 2)])]).ac.total).toBe(16);
    const { ac, itemModifiers } = calculate([leather, worn("Plate", [acBase(18, 0)])]);
    expect(ac.total).toBe(18);
    expect(itemModifiers.map(modifier => modifier.overruled)).toEqual([true, true, undefined]);
  });

  test("a carried shield does not stack with the selected armor option's own", () => {
    const own: PcBuild = { ...derived, armor: { selectedId: "a" as PcArmorId, manual: null, options: [{ id: "a" as PcArmorId, label: "Scale", base: 14, shieldBonus: 2 }] } };
    expect(calculate([shield("Shield", 2)], own).ac.total).toBe(16);
    expect(calculate([shield("Shield +1", 3)], own).ac.total).toBe(17);
  });

  test("magic armor and shields protect only while worn, and their magic also needs the attunement", () => {
    const attuned = { rules: { requiresAttunement: true as const }, copy: { attuned: true as const } };
    const mail = worn("+1 Scale mail", [{ ...acBase(14, 2), requires: "equipped" }, acBonus(1)], attuned);
    const held = worn("+1 Shield", [{ ...acBonus(2), requires: "equipped" }, acBonus(1)], { ...attuned, rules: { ...attuned.rules, category: "shield" } });
    // Homebrew armor with only its magic entered, such as "+1 armor".
    const plain = worn("+1 Armor", [acBonus(1)], { ...attuned, rules: { ...attuned.rules, category: "medium armor" } });
    // The player's armor option already counts the mail's bonus.
    const option: PcBuild = {
      ...derived, armor: { selectedId: "a" as PcArmorId, manual: null, options: [{ id: "a" as PcArmorId, label: "+1 Scale mail", base: 15, ability: "dex", maximumAbilityBonus: 2 }] },
    };
    for (const build of [option, derived]) {
      const before = calculate([], build).ac.total;
      for (const row of [mail, held, plain]) expect(calculate([{ ...row, equipped: undefined }], build).ac.total).toBe(before);
    }
    expect(calculate([mail], option).ac.total).toBe(17);
    expect([mail, held, plain].map(row => calculate([row]).ac.total)).toEqual([17, 15, 13]);
    expect([mail, held, plain].map(row => calculate([{ ...row, copy: undefined }]).ac.total)).toEqual([16, 14, 12]);
  });

  describe("that counts only without armor", () => {
    const bracers = worn("Bracers of Defense", [{ kind: "add", to: "ac", amount: 2, needs: "noArmorOrShield" }]);
    const robe = worn("Robe of the Archmagi", [{ kind: "base", to: "ac", base: 15, abilities: ["dex"], needs: "noArmor" }]);
    const leather = worn("Leather", [acBase(11)], { rules: { category: "light armor" } });
    const overruled = (items: PcInventoryRow[], build = derived) =>
      calculate(items, build).itemModifiers.filter(modifier => modifier.overruled).map(modifier => modifier.item);
    const option = (more: object): PcBuild => ({ ...derived, armor: { selectedId: "a" as PcArmorId, manual: null, options: [{ id: "a" as PcArmorId, label: "Mage Armor", base: 13, ability: "dex", ...more }] } });
    const formula = (name: string): PcBuild => ({
      ...derived, species: { name: "Training", applied: [`effect.armor=formula:${name}`] },
      armor: { options: [], manual: null, selectedId: `formula:${name}` as PcArmorId },
    });

    test("Bracers of Defense add 2 without armor and shield, and are marked as not counted with either", () => {
      expect([calculate([bracers]).ac.total, overruled([bracers])]).toEqual([14, []]);
      expect([calculate([bracers, leather]).ac.total, overruled([bracers, leather])]).toEqual([13, ["Bracers of Defense"]]);
      expect([calculate([bracers, shield("Shield", 2)]).ac.total, overruled([bracers, shield("Shield", 2)])]).toEqual([14, ["Bracers of Defense"]]);
      // Carried armor is not worn.
      expect(calculate([bracers, { ...leather, equipped: undefined }]).ac.total).toBe(14);
    });

    test("they add to Unarmored Defense and to an armor option without a shield of its own", () => {
      // Barbarian 10 + 2 + 1 keeps its shield, which ends the bracers' bonus; monk 10 + 2 + 1.
      expect(calculate([bracers], formula("barbarian")).ac.total).toBe(15);
      expect(calculate([bracers, shield("Shield", 2)], formula("barbarian")).ac.total).toBe(15);
      expect(overruled([bracers, shield("Shield", 2)], formula("barbarian"))).toEqual(["Bracers of Defense"]);
      expect(calculate([bracers], formula("monk")).ac.total).toBe(15);
      expect(calculate([bracers], formula("tortle")).ac.total).toBe(19);
      // A shell ignores armor, but the character still wears it.
      expect([calculate([bracers, leather], formula("tortle")).ac.total, overruled([bracers, leather], formula("tortle"))])
        .toEqual([17, ["Bracers of Defense", "Leather"]]);
      expect(calculate([bracers], option({})).ac.total).toBe(17);
      expect([calculate([bracers], option({ shieldBonus: 2 })).ac.total, overruled([bracers], option({ shieldBonus: 2 }))])
        .toEqual([17, ["Bracers of Defense"]]);
    });

    // PHB p145: the armor table.
    test.each([
      ["Leather", { base: 11 }, 13], ["Studded leather armor", { base: 12 }, 14], ["Half-plate", { base: 15, maximumAbilityBonus: 2 }, 17],
      ["Plate", { base: 18, ability: undefined }, 18], ["+1 Plate armor", { base: 19, ability: undefined }, 19],
      ["Chain mail +1", { base: 16, ability: undefined, adjustment: 1 }, 17], ["Plate and shield", { base: 18, ability: undefined, shieldBonus: 2 }, 20],
      ["Shield and leather", { base: 11, shieldBonus: 2 }, 15],
    ])("a selected option typed as %s is worn armor: neither the bracers nor the robe count", (label, typed, total) => {
      const build = option({ label, ...typed });
      expect([calculate([bracers, robe], build).ac.total, overruled([bracers, robe], build)]).toEqual([total, ["Bracers of Defense", "Robe of the Archmagi"]]);
    });

    test.each([
      ["Mage Armor", {}], ["Plate", { base: 17, ability: undefined }], ["Plate", { base: 18 }], ["Breastplate", { base: 14 }],
      ["+1 Plate", { base: 18, ability: undefined }], ["Plate and shield", { base: 20, ability: undefined }],
      ["Dragon plate", { base: 18, ability: undefined }], ["Leather apron", { base: 11 }],
    ])("one labelled %s with %o is no worn armor", (label, typed) => {
      expect(overruled([bracers], option({ label, ...typed }))).toEqual([]);
    });

    test("an option that is not selected is not worn", () => {
      const { armor, ...rest } = option({ label: "Plate", base: 18, ability: undefined });
      expect(calculate([bracers], { ...rest, armor: { options: armor.options, manual: null } }).ac.total).toBe(14);
    });

    test("a robe's base replaces a lower one, takes a shield, and yields to worn armor even when that is worse", () => {
      expect(calculate([robe]).ac.total).toBe(17);
      expect(calculate([robe, shield("Shield", 2)]).ac.total).toBe(19);
      expect([calculate([robe, leather]).ac.total, overruled([robe, leather])]).toEqual([13, ["Robe of the Archmagi"]]);
      expect([calculate([robe], formula("tortle")).ac.total, overruled([robe], formula("tortle"))]).toEqual([17, ["Robe of the Archmagi"]]);
      const silk = worn("Pride Silk Outfit", [{ kind: "base", to: "ac", base: 11, abilities: ["dex"], needs: "noArmor" }]);
      expect([calculate([silk, robe]).ac.total, overruled([silk, robe])]).toEqual([17, ["Pride Silk Outfit"]]);
    });

    test("a robe is not armor: it leaves Unarmored Defense, Unarmored Movement and the bracers alone", () => {
      const monk: PcBuild = { ...formula("monk"), classes: [{ ...wizard, rules: { unarmoredMovementByLevel: [0, 10, 10, 10, 10] } }] };
      const { ac, speeds } = calculate([robe, bracers], monk);
      expect(ac.formulas[0]).toMatchObject({ eligible: true });
      expect(speeds.walk).toBe(40);
      expect(ac.total).toBe(19);
      expect(overruled([robe, bracers], monk)).toEqual([]);
    });
  });

  test("copies of one item count once whatever they are called, and two items of one name both count", () => {
    const ring = (rowId: string, name: string, itemId: number) => ({ ...worn(name, [acBonus(1)], { itemId }), rowId });
    expect(calculate([ring("a", "Lucky", 11), ring("b", "Protection", 11)]).ac.total).toBe(13);
    expect(calculate([ring("a", "Lucky", 11), ring("b", "Lucky", 12)]).ac.total).toBe(14);
    expect(calculate([worn("Lucky", [acBonus(1)]), { ...worn("lucky", [acBonus(1)]), rowId: "b" }]).ac.total).toBe(13);
  });

  test("a manual Armor Class offers no shield, also while Mage Armor is higher", () => {
    const manual = { ...derived, armor: { options: [], manual: 16 } };
    const board = { changes: [{ source: "Mage Armor", rows: [{ kind: "base" as const, to: "ac" as const, base: 13, abilities: ["dex" as const] }] }] };
    const { ac } = calculatePcSheet(entity, manual, initialPcPlayState(), [shield("Shield", 2)], { board });
    expect(ac).toMatchObject({ total: 17, card: { base: { source: "Mage Armor" } } });
    expect(ac.card.shield).toBeUndefined();
  });

  test("a manual Armor Class wins over every item", () => {
    const items = [worn("Plate", [acBase(18, 0)]), shield("Shield", 2)];
    const { ac, itemModifiers } = calculate(items, { ...derived, armor: { options: [], manual: 12 } });
    expect(ac.total).toBe(12);
    expect(itemModifiers.every(modifier => modifier.overruled)).toBe(true);
  });
});

describe("ability scores, saves and checks", () => {
  const set = (value: number): ItemEffect => ({ kind: "abilityScore", ability: "str", mode: "set", value });
  const raise = (value: number, max?: number): ItemEffect => ({ kind: "abilityScore", ability: "str", mode: "bonus", value, ...(max ? { max } : {}) });

  test("of two items setting a score the highest applies, and bonuses stack on it", () => {
    const { abilities, skills, itemModifiers } = calculate([
      worn("Gauntlets", [set(19)]), worn("Belt", [set(21)]), worn("Tome", [raise(2)]), worn("Stone", [raise(1)]),
    ]);
    expect(abilities.str).toEqual({ score: 24, modifier: 7 });
    expect(skills.athletics.total).toBe(7);
    expect(itemModifiers.filter(modifier => modifier.overruled).map(modifier => modifier.item)).toEqual(["Gauntlets"]);
    expect(calculate([worn("Belt", [set(21)]), worn("Gauntlets", [set(19)])]).abilities.str.score).toBe(21);
  });

  test("a set below the character's own score changes nothing, and a bonus stops at its maximum without lowering a higher score", () => {
    expect(calculate([worn("Weak belt", [set(8)])]).abilities.str.score).toBe(10);
    expect(calculate([worn("Stone", [raise(4, 12)])]).abilities.str.score).toBe(12);
    expect(calculate([worn("Belt", [set(25)]), worn("Stone", [raise(2, 20)])]).abilities.str.score).toBe(25);
  });

  test("save and check bonuses are named on each total, reach initiative and passive Perception, and leave overrides alone", () => {
    const build: PcBuild = { ...derived, saves: { wis: { totalOverride: 9 } } };
    const { saves, skills, initiative, passivePerception } = calculate([
      worn("Cloak", [{ kind: "add", to: "save", amount: 1 }]), worn("Luckstone", [{ kind: "add", to: "save", amount: 1 }, { kind: "add", to: "check", amount: 1 }]),
    ], build);
    expect(saves.dex.total).toBe(4);
    expect(saves.dex.card.counts.map(({ source, amount }) => [source, amount])).toEqual([["Cloak", 1], ["Luckstone", 1]]);
    expect(saves.wis.total).toBe(9);
    expect(skills.arcana.total).toBe(4);
    expect(initiative.total).toBe(3);
    expect(passivePerception.total).toBe(12);
  });
});

test("one copy gives all its rows even when only the other copy's conditional line is chosen", () => {
  const stone = worn("Stone", [
    { kind: "add", to: "check", amount: 1 }, { kind: "add", to: "initiative", amount: 2 },
    { kind: "add", to: "save", amount: 1 }, { kind: "add", to: "save", amount: 2, only: { abilities: ["con"] } },
    { kind: "add", to: "save", amount: 4, when: "against disarming" },
    { kind: "add", to: "dc", amount: 1 }, { kind: "add", to: "dc", amount: 2, only: { purpose: "spell" } },
  ], { itemId: 11 });
  const sheet = calculate([stone, { ...stone, rowId: "second", name: "Another" }]);
  expect(sheet.initiative.total).toBe(2 + 1 + 2);
  expect(pcDc(sheet, { spell: true }).total).toBe(8 + 3 + 1 + 2);
  const { card } = sheet.saves.con;
  expect(card.total).toBe(1 + 1 + 2);
  const chosen = withCalls(card, [card.calls[1].key]);
  expect(chosen.total).toBe(card.total + 4);
  expect(chosen.counts.map(row => row.source)).toEqual(["Another", "Another", "Another"]);
  expect(withCalls(card, card.calls.map(row => row.key)).total).toBe(chosen.total);
});

describe("what makes an effect apply", () => {
  const saves = (requires?: ItemEffect["requires"]): ItemEffect => ({ kind: "add", to: "save", amount: 1, ...(requires ? { requires } : {}) });
  const bonus = (row: PcInventoryRow) => calculate([row]).saves.str.total;

  test("an item that needs attunement does nothing while only worn", () => {
    const cloak = worn("Cloak", [saves()], { rules: { requiresAttunement: true } });
    expect(bonus(cloak)).toBe(0);
    expect(bonus({ ...cloak, equipped: false, copy: { attuned: true } })).toBe(1);
  });

  test("other items must be equipped, unless the effect says otherwise", () => {
    expect(bonus(worn("Ring", [saves()], { equipped: undefined }))).toBe(0);
    expect(bonus(worn("Ring", [saves()]))).toBe(1);
    expect(bonus(worn("Luck charm", [saves("carried")], { equipped: undefined }))).toBe(1);
    expect(bonus(worn("Idol", [saves("attuned")]))).toBe(0);
  });

  test("a row without rules, as for a hidden or deleted item, adds nothing but still fills its attunement slot", () => {
    const row: PcInventoryRow = { rowId: "r", name: "Cloak", quantity: 1, equipped: true, itemId: 4, copy: { attuned: true } };
    expect(calculate([row])).toEqual({ ...calculate([]), attunement: { limit: 3, used: 1, available: 2 } });
  });
});

test("item speeds replace only lower ones, and item defenses are listed with their item after the character's own", () => {
  const { speeds, defenses } = calculate([
    worn("Boots", [{ kind: "gives", to: "speed", mode: "walk", amount: 20 }, { kind: "gives", to: "speed", mode: "fly", amount: 60 }]),
    worn("Ring of fire", [{ kind: "defense", mode: "resist", value: "fire" }, { kind: "defense", mode: "conditionImmune", value: "charmed" }]),
  ]);
  expect(speeds).toEqual({ walk: 30, fly: 60 });
  expect(defenses.resist).toEqual([
    { value: "cold", note: "while raging" }, { value: "fire", rowId: "Ring of fire", item: "Ring of fire" },
  ]);
  expect(defenses.conditionImmune.map(entry => entry.value)).toEqual(["charmed"]);
});

describe("weapons", () => {
  const plusOne: ItemEffect[] = weaponBonus(1);
  const sword = (more: Partial<PcInventoryRow> = {}) => worn("+1 Rapier", plusOne, {
    ...more, rules: { category: "melee weapon", weapon: { damage: { dice: "1d8", type: "piercing" }, weaponCategory: "martial", properties: ["Finesse"] } },
  });

  test("an equipped +1 weapon suggests an attack with +1 to hit and damage, using the better finesse ability", () => {
    const { suggestedAttacks, attacks } = calculate([sword()]);
    expect(suggestedAttacks).toMatchObject([{
      rowId: "+1 Rapier", name: "+1 Rapier", rollValue: 2 + 3 + 1, damageValues: [{ expression: "1d8+3", type: "piercing" }],
    }]);
    expect(attacks).toEqual([]);
    expect(calculate([sword({ equipped: undefined })]).suggestedAttacks).toEqual([]);
  });

  test("the bonus of one weapon does not reach another, and weapon training decides proficiency", () => {
    const club: PcInventoryRow = {
      rowId: "club", name: "Club", quantity: 1, equipped: true,
      rules: { category: "melee weapon", weapon: { damage: { dice: "1d4", type: "bludgeoning" }, weaponCategory: "simple" } },
    };
    const trained: PcBuild = { ...derived, training: { ...derived.training, weapons: ["Simple weapons"] } };
    expect(calculate([sword(), club], trained).suggestedAttacks.map(attack => attack.rollValue)).toEqual([2 + 1, 3]);
  });
});

describe("spells", () => {
  const fireball = (cost: Extract<ItemEffect, { kind: "spell" }>["cost"]): ItemEffect => ({ kind: "spell", name: "Fireball", spellId: 12, level: 5, cost });

  test("a wand casts its spell for charges, with the character's DC and item bonuses", () => {
    const { itemSpells, pools } = calculate([
      worn("Wand", [fireball({ kind: "charges", amount: 3 })]),
      worn("Rod", [spellAttackBonus(1), { kind: "add", to: "dc", amount: 2, only: { purpose: "spell" } }]),
    ]);
    expect(itemSpells).toEqual([{
      rowId: "Wand", item: "Wand", attack: 3 + 3 + 1, dc: 8 + 3 + 3 + 2, modifier: 3,
      spells: [{ name: "Fireball", spellId: 12, level: 5, cost: { kind: "charges", amount: 3 } }],
    }]);
    expect(pools.some(pool => pool.kind === "item")).toBe(false);
  });

  test("a talisman's bonus counts only for a cleric or paladin of its alignment, and follows both", () => {
    // DMG p207: "If you are a good cleric or paladin ... a +2 bonus to spell attack rolls".
    const talisman = worn("Talisman", [{ ...spellAttackBonus(2), wielder: { classes: ["Cleric", "Paladin"], alignment: "good" } }]);
    const wand = worn("Wand", [fireball({ kind: "charges", amount: 3 })]);
    const cleric: PcClass = { id: "c" as PcClass["id"], origin: { name: "Cleric" }, level: 1, hitDie: 8 };
    const bonus = (alignment: string | undefined, classes = [wizard, cleric]) => {
      const build: PcBuild = { ...derived, classes, story: { ...(alignment === undefined ? {} : { alignment }) } };
      return calculate([wand, talisman], build).itemSpells[0].attack - calculate([wand], build).itemSpells[0].attack;
    };
    expect(bonus("Lawful Good")).toBe(2);
    expect(bonus("neutral good")).toBe(2);
    for (const alignment of [undefined, "", "Neutral", "Lawful Evil"]) expect(bonus(alignment)).toBe(0);
    expect(bonus("Lawful Good", [wizard])).toBe(0);
    for (const [name, mark] of [["Priest", "effect.cleric=WoW"], ["Death Knight", "effect.paladin=deathKnight"]]) {
      const copy = { ...cleric, origin: { name, applied: [mark] } };
      expect(bonus("Lawful Good", [wizard, copy])).toBe(2);
      expect(bonus("Lawful Evil", [wizard, copy])).toBe(0);
      expect(bonus("Lawful Good", [wizard, { ...copy, origin: { name, book: "WoW" } }])).toBe(0);
    }
  });

  test("the ability of a species' save DC alone is no spellcasting ability for an item", () => {
    const source = { id: "own" as PcSpellSourceId, origin: { name: "Kender", catalogId: 9 }, ability: "dex" as const, spells: [] };
    const species = (key: string, catalogId?: number) => ({ name: "Kender", ...(catalogId ? { catalogId } : {}), choices: [{ key, selections: [{ key: "dex", label: "Dexterity" }] }] });
    const unlinked = { ...source, origin: { name: "Kender" } };
    const cast = (build: PcBuild) => calculate([worn("Wand", [fireball({ kind: "charges", amount: 3 })])], build).itemSpells[0].attack;
    const plain = { ...derived, classes: [], spellSources: [] };
    const dc = species("save-dc-ability", 9);
    expect(cast({ ...plain, species: dc, spellSources: [source] })).toBe(cast(plain));
    // As a viewer the species is hidden from reads it.
    expect(cast({ ...plain, species: species("save-dc-ability"), spellSources: [unlinked] })).toBe(cast(plain));
    // A Duergar's spellcasting ability counts from level 1, before its first spell at 3; so does a source of anything else.
    expect(cast({ ...plain, species: species("spellcasting-ability", 9), spellSources: [source] })).toBeGreaterThan(cast(plain));
    for (const other of [{ ...source, origin: { name: "Own" } }, { ...source, featureId: "feat" as PcFeatureId }]) {
      expect(cast({ ...plain, species: dc, spellSources: [other] })).toBeGreaterThan(cast(plain));
    }
  });

  test("a spell with the item's own save DC or attack bonus carries it, beside spells that use the character's", () => {
    const { itemSpells } = calculate([worn("Rod", [
      { kind: "add", to: "dc", amount: 2, only: { purpose: "spell" } }, fireball({ kind: "charges", amount: 3 }),
      { kind: "spell", name: "Banishment", saveDc: 20, cost: { kind: "atWill" } },
      { kind: "spell", name: "Ray of Frost", attackBonus: 5, cost: { kind: "atWill" } },
    ])]);
    expect(itemSpells).toMatchObject([{ dc: 8 + 3 + 3 + 2, attack: 3 + 3 }]);
    expect(itemSpells[0].spells.map(({ saveDc, attackBonus }) => [saveDc, attackBonus])).toEqual([[undefined, undefined], [20, undefined], [undefined, 5]]);
  });

  test("a spell used a number of times per rest has its own uses, which go with the item", () => {
    const ring = worn("Ring", [fireball({ kind: "perRest", uses: 2, rest: "long" })]);
    const sheet = calculate([ring]);
    const pool = sheet.pools.find(entry => entry.id === sheet.itemSpells[0].spells[0].poolId);
    expect(pool).toMatchObject({ kind: "item", label: "Ring: Fireball", capacity: 2, current: 2, recovery: [{ on: "long", kind: "all" }] });
    expect(calculate([{ ...ring, equipped: undefined }]).pools.some(entry => entry.kind === "item")).toBe(false);
  });

  test("12-N3: uses of a linked spell are kept under its ID, so renaming the spell keeps them spent; a spell named only keeps its name key", () => {
    const cost = { kind: "perRest", uses: 2, rest: "long" } as const;
    const ring = worn("Ring", [fireball(cost)]);
    const poolOf = (row: PcInventoryRow) => calculate([row]).itemSpells[0].spells[0].poolId!;
    const id = poolOf(ring);
    expect(id).toBe("item:Ring:#12");
    expect(poolOf(worn("Ring", [{ kind: "spell", name: "Fire Storm", spellId: 12, cost }]))).toBe(id);
    expect(poolOf(worn("Ring", [{ kind: "spell", name: "Fireball", cost }]))).toBe("item:Ring:fireball");
    const spent = calculatePcSheet(entity, derived, { ...initialPcPlayState(), spent: { [id]: 1 } },
      [worn("Ring", [{ kind: "spell", name: "Fire Storm", spellId: 12, cost }])]).pools.find(pool => pool.id === id);
    expect(spent).toMatchObject({ current: 1, spent: 1 });
  });
});

test("a weapon whose copies each have one damage type deals that one once it is chosen, and every other item still asks", () => {
  const breath = (fixed?: true): ItemEffect => ({ kind: "add", to: "damage", amount: { count: 2, sides: 6 }, types: ["cold", "fire"], only: { with: ["this"] }, ...(fixed && { fixed }) });
  const parts = (row: string, effect: ItemEffect, damageType?: string) => calculate([worn(row, [effect], {
    ...(damageType && { copy: { damageType } }), rules: { weapon: { damage: { dice: "1d8", type: "slashing" } } as never },
  })]).suggestedAttacks[0].damageValues.map(({ expression, type }) => [expression, type]);
  const asked = ["2d6", "cold or fire"];
  expect(parts("Wrath", breath(true)).at(-1)).toEqual(asked);
  expect(parts("Wrath", breath(true), "fire").at(-1)).toEqual(["2d6", "fire"]);
  // Its item was edited since, and no longer has that type.
  expect(parts("Wrath", breath(true), "acid").at(-1)).toEqual(asked);
  expect(parts("Flail", breath(), "fire").at(-1)).toEqual(asked);
});
