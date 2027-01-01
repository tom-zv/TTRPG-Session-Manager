import { describe, expect, test } from "vitest";
import type { PcArmorId, PcBuild, PcClass, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, pcEffectMark, pcGrantedEffects, validatePcBuild } from "./pcSheet.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcConstitutionGain, pcConstitutionHitPoints } from "./pcChangePlan.js";
import { pcAdjustedMaximum, pcArmorWearer, pcChangeMark, pcDerivedSize, pcHitPointBonus, pcMarkedChange, pcMaximumBonus, pcOwedHitPoints, pcSettledMaximum } from "./pcVitals.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 28, ac: 12,
  abilityScores: { str: 10, dex: 14, con: 16, int: 10, wis: 18, cha: 10 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const base = initialPcBuild(entity);
const pcClass = (name: string, level: number): PcClass =>
  ({ id: name as PcClass["id"], origin: { name }, level, hitDie: 8 });
const feature = (catalogId: number, ...applied: string[]): PcFeature => ({
  id: `feature-${catalogId}` as PcFeature["id"], name: "Grant", category: "class", choices: [], paragraphs: [],
  source: { name: "Grant", catalogId, applied },
});

describe("Maximum HP from accepted owners", () => {
  const dwarf: PcBuild = {
    ...base, classes: [pcClass("Fighter", 3)],
    species: { name: "Dwarf", catalogId: 1, choices: [], applied: ["effect.hp=level:1"] },
  };
  const tough = feature(2, "effect.hp=level:2");

  test("Tough stacks with Dwarf through a multiclass level, Undo and either removal", () => {
    const both = { ...dwarf, features: [tough] };
    const fourth = { ...both, classes: [...both.classes, pcClass("Wizard", 1)] };
    expect(pcAdjustedMaximum(28, pcOwedHitPoints(pcHitPointBonus(dwarf)))).toBe(31);
    expect(pcHitPointBonus(both)).toBe(9);
    expect(pcAdjustedMaximum(31, pcOwedHitPoints(pcHitPointBonus(both), 3))).toBe(37);
    expect(pcHitPointBonus(fourth)).toBe(12);
    expect(pcAdjustedMaximum(37 + 6, pcOwedHitPoints(pcHitPointBonus(fourth), 9))).toBe(46);
    expect(pcAdjustedMaximum(46 - 6, pcOwedHitPoints(pcHitPointBonus(both), 12))).toBe(37);
    expect(pcAdjustedMaximum(37, pcOwedHitPoints(pcHitPointBonus(dwarf), 9))).toBe(31);
    expect(pcAdjustedMaximum(37, pcOwedHitPoints(pcHitPointBonus({ ...both, species: undefined }), 9))).toBe(34);
    expect(pcOwedHitPoints(pcHitPointBonus(both), 9)).toBe(0);
  });

  test("identical grants from different sources stack, repeated catalog identities count once", () => {
    const copy = { ...feature(2, "effect.hp=level:2"), id: "again" as PcFeature["id"] };
    const features = [tough, copy, feature(3, "effect.hp=level:2")];
    expect(pcHitPointBonus({ ...dwarf, features })).toBe(15);
    expect(pcHitPointBonus({ ...dwarf, features: features.slice(1) })).toBe(15);
  });

  test("Draconic Resilience follows Sorcerer alone on both the subclass and its feature", () => {
    const sorcerer = pcClass("Sorcerer", 5), fighter = pcClass("Fighter", 2);
    const draconic: PcFeature = { ...feature(4, "effect.hp=class:1"), category: "subclass", classId: sorcerer.id };
    const build = { ...base, classes: [fighter, sorcerer], features: [draconic] };
    expect(pcHitPointBonus(build)).toBe(5);
    expect(pcHitPointBonus(build, [{ ...fighter, level: 1 }, sorcerer])).toBe(5);
    expect(pcHitPointBonus(build, [fighter, { ...sorcerer, level: 4 }])).toBe(4);
    expect(pcHitPointBonus(build, [fighter])).toBe(0);
    expect(pcHitPointBonus({ ...base, classes: [fighter, { ...sorcerer, subclass: { name: "Draconic", applied: ["effect.hp=class:1"] } }] })).toBe(5);
  });

  test("Boon of Fortitude gives 40 once and removal cannot reduce a maximum below one", () => {
    const boon = { ...base, classes: [pcClass("Wizard", 19)], features: [feature(5, "effect.hp=flat:40")] };
    expect(pcHitPointBonus(boon)).toBe(40);
    expect(pcOwedHitPoints(0, 40)).toBe(-40);
    expect(pcAdjustedMaximum(3, pcOwedHitPoints(0, 3))).toBe(1);
    expect(pcAdjustedMaximum(9990, 40)).toBe(9999);
  });
});

test("an item adds to maximum HP by level while it counts, and armor only while it is worn", () => {
  const level = { kind: "add", to: "hpMax", amount: { of: "level" } } as const;
  const armor = (more: Partial<PcInventoryRow>): PcInventoryRow => ({ rowId: "plate", name: "Plate", quantity: 1, ...more,
    rules: { category: "heavy armor", requiresAttunement: true, effects: [{ kind: "base", to: "ac", base: 18, abilities: [] }, { kind: "add", to: "hpMax", amount: 10 }, level] } });
  const axe: PcInventoryRow = { rowId: "axe", name: "Axe", quantity: 1, copy: { attuned: true }, rules: { requiresAttunement: true, effects: [level] } };
  const fighter: PcBuild = { ...base, classes: [pcClass("Fighter", 5), pcClass("Wizard", 2)] };
  const bonus = (rows: PcInventoryRow[]) => [pcMaximumBonus(fighter, 14, rows), calculatePcSheet(entity, fighter, initialPcPlayState(), rows).hp.bonus];
  expect(bonus([armor({ equipped: true, copy: { attuned: true } }), axe])).toEqual([24, 24]);
  expect(bonus([armor({ equipped: true }), axe])).toEqual([7, 7]);
  expect(bonus([armor({ copy: { attuned: true } })])).toEqual([0, 0]);
});

test("two copies of one item add to maximum HP once, by the stronger copy, and another item adds to it", () => {
  const ring = (rowId: string, itemId: number | undefined, name: string, ...amounts: number[]): PcInventoryRow => ({ rowId, name, quantity: 1, equipped: true, ...(itemId && { itemId }),
    rules: { effects: amounts.map(amount => ({ kind: "add" as const, to: "hpMax" as const, amount })) } });
  const bonus = (...rows: PcInventoryRow[]) => [pcMaximumBonus(base, 14, rows), calculatePcSheet(entity, base, initialPcPlayState(), rows).hp.bonus];
  const silver = ring("a", 71, "Silver Ring", 5);
  expect(bonus(silver, ring("b", 71, "Grandfather's ring", 5))).toEqual([5, 5]);
  expect(bonus(silver, ring("b", 71, "Silver Ring", 4, 3))).toEqual([7, 7]);
  expect(bonus(silver, ring("b", 72, "Silver Ring", 5))).toEqual([10, 10]);
  expect(bonus(ring("a", undefined, "Silver Ring", 5), ring("b", undefined, "silver ring", 5))).toEqual([5, 5]);
});

describe("Maximum HP from items that change Constitution", () => {
  const wizard: PcBuild = { ...base, classes: [pcClass("Wizard", 5)] };
  const worn = (mode: "set" | "bonus", value: number, more: Partial<PcInventoryRow> = {}): PcInventoryRow => ({
    rowId: `${mode}${value}`, name: "Trinket", quantity: 1, equipped: true, ...more,
    rules: { effects: [{ kind: "abilityScore", ability: "con", mode, value }], ...more.rules },
  });
  const amulet = worn("set", 19);

  test.each([
    ["a set score above the own one", 14, [amulet], 10],
    ["an own score already above it", 20, [amulet], 0],
    ["a bonus", 14, [worn("bonus", 2)], 5],
    ["a set score with a bonus on top", 14, [amulet, worn("bonus", 2)], 15],
    ["a penalty", 14, [worn("bonus", -4)], -10],
    ["an unequipped item", 14, [worn("set", 19, { equipped: false })], 0],
    ["an item still waiting for attunement", 14, [worn("set", 19, { rules: { requiresAttunement: true, effects: amulet.rules!.effects } })], 0],
  ])("%s counts on each of five levels", (_, con, rows, bonus) => {
    expect(pcMaximumBonus(wizard, con, rows)).toBe(bonus);
  });

  test("a recorded roll keeps its floor of 1, and a level that owes its roll gets nothing yet", () => {
    const level = (at: number, more: object) => ({ level: at, classId: wizard.classes[0].id, spells: [], ...more });
    const levels = [level(1, { hp: { method: "max" as const, value: 8 } }), level(2, { hp: { method: "roll" as const, value: 1 } }), level(3, { rollOwed: true as const })];
    // At CON 6 the roll of 1 gives 1, not -1. At 19 it gives 5, so the level gains 4 where the first gains 6.
    expect(pcMaximumBonus({ ...wizard, classes: [pcClass("Wizard", 3)], levels }, 6, [amulet])).toBe(10);
  });

  test("an own increase under the amulet moves no HP, and what it gives stays when the amulet leaves", () => {
    const base = pcConstitutionHitPoints(42, wizard, wizard, 14, 16, [amulet]);
    const raised = pcSettledMaximum(wizard, [amulet], { base, credit: 10, held: 14, con: 16 });
    expect(raised).toEqual({ maximum: 42, credit: 5, owed: 0 });
    const off = pcSettledMaximum(wizard, [], { base: raised.maximum, credit: raised.credit, held: 16, con: 16 });
    // 32 without the amulet at CON 14, and one more on each of five levels at CON 16.
    expect(off).toMatchObject({ maximum: 37, credit: 0 });
  });

  test("a typed maximum stays as typed, and an encounter keeps the amount owed", () => {
    expect(pcSettledMaximum(wizard, [amulet], { base: 50, held: 14, con: 14, typed: true })).toMatchObject({ maximum: 50, credit: 10 });
    expect(pcSettledMaximum(wizard, [amulet], { base: 32, held: 14, con: 14, bound: true })).toEqual({ maximum: 32, credit: 0, owed: 10 });
  });

  test("a loss owed in an encounter is whole at a maximum of 1, so taking it back there leaves nothing owed", () => {
    const save = (credit: number, from: number, to: number) => pcSettledMaximum(wizard, [], {
      base: 1, credit, held: from, con: to, bound: true, gained: pcConstitutionGain(wizard, wizard, from, to, []),
    });
    expect(save(0, 14, 12)).toEqual({ maximum: 1, credit: 5, owed: -5 });
    expect(save(5, 12, 14)).toEqual({ maximum: 1, credit: 0, owed: 0 });
  });
});

const shield: PcInventoryRow = {
  rowId: "shield", name: "Shield", quantity: 1, equipped: true,
  rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] },
};
const armor = (weight: string): PcInventoryRow => ({
  rowId: weight, name: weight, quantity: 1, equipped: true,
  rules: { category: `${weight} armor`, effects: [{ kind: "base", to: "ac", base: 18, abilities: [] }] },
});
const armorClass = (build: PcBuild, rows: PcInventoryRow[]) =>
  calculatePcSheet(entity, { ...build, armor: { ...build.armor, manual: null } }, initialPcPlayState(), rows).ac;
const formulas = (build: PcBuild, ...rows: PcInventoryRow[]) => armorClass(build, rows).formulas;
/** What the features add: each is called Grant. */
const granted = (build: PcBuild, rows: PcInventoryRow[]) =>
  armorClass(build, rows).card.counts.reduce((sum, { source, amount }) => sum + (source === "Grant" ? amount : 0), 0);

describe("Armor alternatives and bonuses", () => {
  const barbarian = feature(1, pcEffectMark("armor", "formula:barbarian"));
  const monk = feature(2, "effect.armor=formula:monk");
  const build = { ...base, features: [barbarian, monk], armor: { options: [], manual: null, selectedId: "formula:monk" as PcArmorId } };

  test("a shield suspends Monk without choosing Barbarian and removing it restores the same offer", () => {
    expect(formulas(build)).toMatchObject([
      { total: 15, classGranted: true, eligible: true }, { total: 16, eligible: true },
    ]);
    expect(formulas(build, shield)).toMatchObject([
      { total: 17, eligible: true }, { total: 14, eligible: false, reason: expect.stringMatching(/shield/i) },
    ]);
    expect(build.armor.selectedId).toBe("formula:monk");
    expect(formulas(build, { ...shield, equipped: false })[1]).toMatchObject({ total: 16, eligible: true });
    expect(validatePcBuild(build)).toEqual([]);
  });

  test("a typed option's shield stays with that option when previewing another base", () => {
    const id = "typed" as PcArmorId;
    const typed = { ...build, armor: { selectedId: id, manual: null, options: [{ id, label: "Shield", base: 10, shieldBonus: 2 }] } };
    expect(formulas(typed)).toMatchObject([{ total: 15, eligible: true }, { total: 16, eligible: true }]);
    expect(formulas(typed, shield)).toMatchObject([{ total: 17, eligible: true }, { total: 14, eligible: false }]);
  });

  test("subclass alternatives keep their individual shield rules even without a visible catalog link", () => {
    const source = { name: "Hidden", applied: ["effect.armor=formula:dance", "effect.armor=formula:genie", "effect.armor=formula:immortal"] };
    const hidden = { ...base, features: [{ ...feature(3), category: "subclass" as const, source }] };
    expect(formulas(hidden, shield)).toMatchObject([
      { eligible: false, classGranted: true }, { eligible: true, total: 14 }, { eligible: false },
    ]);
    expect(formulas(hidden).map(entry => entry.total)).toEqual([12, 12, 15]);
  });

  test("distinct bases never add, duplicate IDs appear once and the last removal ends a selection", () => {
    const dragon = { ...feature(3, "effect.armor=formula:draconic-2024"), category: "subclass" as const };
    const selected = { ...build, armor: { options: [], manual: null, selectedId: "formula:barbarian" as PcArmorId } };
    const held = { ...selected, features: [barbarian, dragon, feature(4, "effect.armor=formula:barbarian")] };
    expect(formulas(held)).toMatchObject([{ total: 15 }, { total: 12, classGranted: true }]);
    const removed = { ...held, features: [dragon] };
    expect(formulas(removed)).toMatchObject([{ total: 12 }]);
    expect(validatePcBuild(removed)).toMatchObject([{ field: "armor.selectedId" }]);
  });

  test("a Tortle's 17 ignores Dexterity and worn armor in both printings, and a shield adds to it", () => {
    const shell = (id: string) => ({ ...base, species: { name: "Tortle", applied: [`effect.armor=formula:${id}`] } });
    expect(formulas(shell("tortle"), shield)).toMatchObject([{ total: 19, eligible: true, classGranted: false }]);
    for (const id of ["tortle", "tortle-ttp"]) {
      for (const weight of ["light", "medium", "heavy"]) {
        expect(formulas(shell(id), armor(weight))[0]).toMatchObject({ eligible: true, total: 17 });
        expect(formulas(shell(id), armor(weight), shield)[0]).toMatchObject({ eligible: true, total: 19 });
      }
    }
  });

  // XGE p74: "While you aren't wearing armor, you can calculate your AC as 13 + your Dexterity modifier. You can use a shield".
  test("Dragon Hide gives 13 + Dexterity without armor, with a shield, and never beside another base", () => {
    const hide = { ...base, features: [{ ...feature(9, "effect.armor=formula:dragon-hide"), category: "feat" as const }] };
    expect(formulas(hide)).toMatchObject([{ total: 15, eligible: true, classGranted: false }]);
    expect(formulas(hide, shield)).toMatchObject([{ total: 17, eligible: true }]);
    expect(formulas(hide, armor("light"))).toMatchObject([{ total: 18, eligible: false }]);
  });

  // SRD 5.1 p56: a character who has Unarmored Defense does not gain it a second time from another class.
  describe("a second Unarmored Defense under the 2014 rules", () => {
    const taken = (name: string, id: string, book: string | undefined, level: number | undefined = 1): PcFeature => ({
      ...feature(id.length, `effect.armor=formula:${id}`), id: name as PcFeature["id"], classId: name as PcClass["id"], ...(level === undefined ? {} : { level }),
      source: { name: "Unarmored Defense", ...(book ? { book } : {}), applied: [`effect.armor=formula:${id}`] },
    });
    const order = (...names: string[]) => names.map((name, index) => ({ level: index + 1, classId: name as PcClass["id"], spells: [] }));
    const both = (books: [string?, string?], names: string[] | undefined, selectedId?: string): PcBuild => ({
      ...base, classes: [pcClass("Barbarian", 1), pcClass("Monk", 1)], ...(names ? { levels: order(...names) } : {}),
      features: [taken("Barbarian", "barbarian", books[0]), taken("Monk", "monk", books[1])],
      armor: { options: [], manual: null, ...(selectedId ? { selectedId: `formula:${selectedId}` as PcArmorId } : {}) },
    });
    const offered = (build: PcBuild) => formulas(build).map(entry => entry.id.slice("formula:".length));

    test("the class taken first keeps its own, whichever it is", () => {
      expect(offered(both(["PHB", "PHB"], ["Barbarian", "Monk"]))).toEqual(["barbarian"]);
      expect(offered(both(["PHB", "PHB"], ["Monk", "Barbarian"]))).toEqual(["monk"]);
    });

    test("only a 2014 feature is lost: 2024 offers both, and a 2024 class can add its own to a 2014 one", () => {
      expect(offered(both(["XPHB", "XPHB"], ["Barbarian", "Monk"]))).toEqual(["barbarian", "monk"]);
      expect(offered(both(["PHB", "XPHB"], ["Barbarian", "Monk"]))).toEqual(["barbarian", "monk"]);
      expect(offered(both(["XPHB", "PHB"], ["Barbarian", "Monk"]))).toEqual(["barbarian"]);
    });

    test("both stay when the build cannot tell which came first, or a book is not named", () => {
      expect(offered(both(["PHB", "PHB"], undefined))).toEqual(["barbarian", "monk"]);
      expect(offered(both([undefined, undefined], ["Barbarian", "Monk"]))).toEqual(["barbarian", "monk"]);
      const added = both(["PHB", "PHB"], ["Barbarian", "Monk"]);
      expect(offered({ ...added, features: added.features.map(({ classId: _, ...entry }) => entry) })).toEqual(["barbarian", "monk"]);
    });

    test("one already selected stays selected and savable", () => {
      const selected = both(["PHB", "PHB"], ["Barbarian", "Monk"], "monk");
      expect(offered(selected)).toEqual(["barbarian", "monk"]);
      expect(validatePcBuild(selected).filter(issue => issue.field === "armor.selectedId")).toEqual([]);
    });
  });

  test("only body armor enables Defense and only heavy enables Soul of the Forge", () => {
    const defense = feature(5, 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"armor"}');
    const bonuses = { ...base, features: [
      barbarian, defense, { ...feature(5, 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"armor"}'), id: "repeat" as PcFeature["id"] }, feature(6, 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"heavyArmor"}'),
      feature(7, 'effect.change={"kind":"add","to":"ac","amount":1}'), feature(8, 'effect.change={"kind":"add","to":"ac","amount":1}'),
    ] };
    expect(granted(bonuses, [shield])).toBe(2);
    expect(granted(bonuses, [armor("medium"), shield])).toBe(3);
    expect(granted(bonuses, [armor("heavy")])).toBe(4);
    expect(formulas(bonuses, shield)[0].total).toBe(19);
  });

  // GGR p20, Carapace.
  test("a bonus without heavy armor counts bare, with a shield and in medium armor, never in heavy armor", () => {
    const carapace = { ...base, features: [feature(5, 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"notHeavyArmor"}')] };
    expect([[], [shield], [armor("light")], [armor("medium"), shield], [armor("heavy")]].map(rows => granted(carapace, rows))).toEqual([1, 1, 1, 1, 0]);
  });
});

test("the sheet reads all four accepted effects alongside existing initiative grants", () => {
  const species = { name: "Mixed", applied: [
    "effect.hp=level:1", "effect.armor=formula:goblin", 'effect.change={"kind":"add","to":"ac","amount":1}', "effect.size=small@1,medium@5", 'effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}',
  ] };
  expect(pcGrantedEffects({ ...base, species })).toMatchObject({
    hp: [{ by: "level", amount: 1 }], armor: [{ id: "formula:goblin", classGranted: false }], changes: [{ source: "Mixed", rows: [{ kind: "add", to: "ac", amount: 1 }, { kind: "add", to: "initiative", amount: 5 }] }],
    size: [{ level: 1, size: "small" }, { level: 5, size: "medium" }],
  });
});

test("Verdan changes size at five and on Undo, with an override only while the species remains", () => {
  const verdan = { ...base, species: { name: "Verdan", applied: [pcEffectMark("size", "small@1,medium@5")] } };
  expect([4, 5, 4].map(level => pcDerivedSize(verdan, level))).toEqual(["small", "medium", "small"]);
  expect(pcDerivedSize({ ...verdan, sizeOverride: "large" }, 4)).toBe("large");
  expect(pcDerivedSize({ ...verdan, sizeOverride: null }, 5)).toBe("medium");
  expect(pcDerivedSize({ ...base, sizeOverride: "large" }, 4)).toBeUndefined();
});

test("a change of Armor Class has one mark in whatever order its keys come, and gives the same row back", () => {
  const row = { kind: "add", to: "ac", amount: { of: "cha", times: 2 }, when: "in dim light" } as const;
  const mark = pcChangeMark(row);
  expect(pcChangeMark({ when: row.when, amount: { times: 2, of: "cha" }, to: "ac", kind: "add" })).toBe(mark);
  expect(pcMarkedChange(mark)).toEqual(row);
});

test("malformed and unknown marks grant nothing, including a partly malformed size progression", () => {
  const species = { name: "Odd", applied: [
    "effect.hp=level:x", "effect.hp=level:2=bad", "effect.hp=flat:0", "effect.hp=class:1",
    "effect.armor=unknown", "effect.armor=formula:monk=extra", 'effect.change={"kind":"add","to":"ac","amount":1.5}',
    "effect.size=big@0", "effect.size=small@1,medium@0", "effect.size=small@1,large@1",
  ] };
  const build = { ...base, species, classes: [pcClass("Wizard", 1)] };
  expect(pcHitPointBonus(build)).toBe(0);
  expect(formulas(build)).toEqual([]);
  expect(granted(build, [])).toBe(0);
  expect(pcDerivedSize(build, 5)).toBeUndefined();
  expect(pcGrantedEffects(build)).toEqual(pcGrantedEffects(base));
});

// SRD 5.2.1 p92, p177: no Armor Class from a 2024 shield without training. An empty training list alone proves nothing.
test("with no armor training recorded, a shield counts unless every class is known to give none", () => {
  const marked = (name: string, book: string): PcClass => ({ ...pcClass(name, 4), origin: { name, book, catalogId: 1, choices: [], applied: ["effect.shieldTraining=none"] } });
  const untrained = (classes: PcClass[], armorTraining: string[] = []) =>
    pcArmorWearer({ ...base, classes, training: { ...base.training, armor: armorTraining } }, [shield]).untrainedShields?.size;
  expect(untrained([marked("Sorcerer", "XPHB")])).toBe(1);
  expect(untrained([marked("Sorcerer", "XPHB"), marked("Monk", "XPHB")])).toBe(1);
  expect(untrained([marked("Sorcerer", "XPHB"), pcClass("Typed", 1)])).toBe(0);
  expect(untrained([])).toBe(0);
  expect(untrained([marked("Sorcerer", "XPHB")], ["Shields"])).toBe(0);
  expect(untrained([marked("Sorcerer", "PHB")])).toBe(0);
});
