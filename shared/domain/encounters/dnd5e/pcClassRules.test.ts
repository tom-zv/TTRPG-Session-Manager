import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogSpellcastingRules } from "shared/DTO/pcCatalog/types.js";
import type {
  PcBuild, PcCalculatedSheet, PcClass, PcManualPoolId, PcPlayState, PcPoolDefinition, PcSpellId, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { classCasting } from "./pcClassRules.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, validatePcBuild } from "./pcSheet.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Brannoc", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 10, dex: 10, con: 10, int: 12, wis: 16, cha: 14 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

const casting = (progression: PcCatalogSpellcastingRules["progression"], extra: Partial<PcCatalogSpellcastingRules> = {}): PcCatalogSpellcastingRules =>
  ({ progression, preparation: "prepared", ...extra });

const pcClass = (name: string, level: number, spellcasting?: PcCatalogSpellcastingRules, extra: Partial<PcClass> = {}): PcClass => ({
  id: name as PcClass["id"], origin: { name }, level, hitDie: 8, ...(spellcasting ? { rules: { spellcasting } } : {}), ...extra,
});

/** A character whose first class has a spell source holding a cantrip and one spell of each level. */
function calculate(classes: PcClass[], extra: Partial<PcBuild> = {}, spent: PcPlayState["spent"] = {}): PcCalculatedSheet {
  const build: PcBuild = {
    ...initialPcBuild(entity), classes, levels: classRecords(...classes),
    spellSources: [{
      id: "list" as PcSpellSourceId, origin: classes[0].origin, classId: classes[0].id,
      spells: Array.from({ length: 10 }, (_, level) => ({ id: `level-${level}` as PcSpellId, name: `Spell ${level}`, level, availability: "preparable" })),
    }],
    ...extra,
  };
  expect(validatePcBuild(build)).toEqual([]);
  return calculatePcSheet(entity, build, { ...initialPcPlayState(), spent });
}

const slots = (sheet: PcCalculatedSheet) => Object.fromEntries(sheet.pools
  .filter(pool => pool.kind === "slot").map(pool => [pool.slotLevel, pool.capacity]));
const eligible = (sheet: PcCalculatedSheet) => sheet.spells.filter(spell => spell.eligible).map(spell => spell.level);

describe("PC class rules", () => {
  test("book additions repeat the last cell independently of cantrips and preparation", () => {
    const rules = casting("full", {
      bookByLevel: [6, 2], allowLowerBookLevels: true, countByLevel: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16],
      cantripsByLevel: [3, 3, 3, 4, 4, 4, 4, 4, 4, 5],
    });
    for (const [level, additions, total, cantripLimit, prepared] of [
      [1, 6, 6, 3, 4], [2, 2, 8, 3, 5], [4, 2, 12, 4, 7], [10, 2, 24, 5, 15], [11, 2, 26, 5, 16],
    ]) {
      const entry = pcClass("Mage", level, rules);
      expect(classCasting(entry)).toMatchObject({ book: { additions, total, allowLowerLevels: true }, cantripLimit });
      expect(calculate([entry]).spellPreparation[0].limit).toBe(prepared);
    }
    expect(classCasting(pcClass("Wizard", 4, casting("full", { countByLevel: [7] }))).book).toBeUndefined();
  });

  test("fixed spells unlock once at their exact class level and never raise pact slots or preparation", () => {
    const sixth = { level: 11, spellLevel: 6, count: 1 };
    const seventh = { level: 13, spellLevel: 7, count: 2 };
    const rules = casting("pact", { fixedUnlocks: [sixth, seventh], countByLevel: [10] });
    const fixed = (level: number) => classCasting(pcClass("Binder", level, rules)).fixed;
    expect(fixed(10)).toEqual({ additions: 0, total: 0, unlocks: [] });
    expect(fixed(11)).toEqual({ additions: 1, total: 1, unlocks: [sixth] });
    expect(fixed(12)).toEqual({ additions: 0, total: 1, unlocks: [sixth] });
    expect(fixed(13)).toEqual({ additions: 2, total: 3, unlocks: [sixth, seventh] });
    expect(calculate([pcClass("Binder", 13, rules)]).spellPreparation[0]).toMatchObject({ limit: 10, maxLevel: 5 });
  });

  test("names alone confer no shared slots, pact slots, recovery or preparation", () => {
    const sheet = calculate([pcClass("Wizard", 3), pcClass("Warlock", 3),
      pcClass("Fighter", 7, undefined, { rulesClass: "fighter", subclass: { name: "Eldritch Knight" } })]);
    expect(sheet.pools.map(pool => pool.kind)).toEqual(["hitDie", "hitDie", "hitDie"]);
    expect(sheet.spellPreparation[0]).toMatchObject({ maxLevel: -1, limit: 0 });
    expect(eligible(sheet)).toEqual([]);
  });

  test("explicit progression and preparation overrides do not borrow recovery or defaults from a name", () => {
    const sheet = calculate([pcClass("Wizard", 2, undefined, { spellcasting: "full", preparedByLevel: [1, 2] })]);
    expect(slots(sheet)).toEqual({ 1: 3 });
    expect(sheet.spellPreparation[0].limit).toBe(2);
    expect(sheet.pools.some(pool => pool.kind === "arcaneRecovery")).toBe(false);
  });

  test("explicit casting overrides keep their tables on renamed classes", () => {
    const knight = calculate([pcClass("Guard", 7, undefined, { spellcasting: "third" })]);
    expect(slots(knight)).toEqual({ 1: 4, 2: 2 });
    expect(knight.spellPreparation[0]).toMatchObject({ maxLevel: 2, limit: 5 });
    expect(knight.spells[0].ability).toBe("int");

    const paladin = calculate([pcClass("Knight", 2, undefined, { rulesClass: "paladin" }), pcClass("Mage", 3, undefined, { rulesClass: "sorcerer" })]);
    expect(slots(paladin)).toEqual({ 1: 4, 2: 3 });
    expect(paladin.spellPreparation[0]).toMatchObject({ maxLevel: 1, limit: 3 });
  });

  test("a class with rules gets nothing from an official name", () => {
    const wizard = calculate([pcClass("Wizard", 5, casting("none"), { rulesClass: "wizard" })]);
    expect(wizard.pools.map(pool => pool.kind)).toEqual(["hitDie"]);
    expect(eligible(wizard)).toEqual([]);
    const bard = calculate([pcClass("Bard", 5, undefined, { rules: {} })]);
    expect(bard.pools.map(pool => pool.kind)).toEqual(["hitDie"]);
    expect(bard.skills.arcana.rank).toBe("none");
  });

  test.each([
    ["2014 Paladin", 1, casting("half"), {}],
    ["2014 Paladin", 2, casting("half"), { 1: 2 }],
    ["2014 Paladin", 5, casting("half"), { 1: 4, 2: 2 }],
    ["2024 Paladin", 1, casting("half", { roundUp: true }), { 1: 2 }],
    ["2024 Paladin", 5, casting("half", { roundUp: true }), { 1: 4, 2: 2 }],
    ["Eldritch Knight", 2, casting("third"), {}],
    ["Eldritch Knight", 3, casting("third"), { 1: 2 }],
    ["Eldritch Knight", 4, casting("third"), { 1: 3 }],
    ["Eldritch Knight", 7, casting("third"), { 1: 4, 2: 2 }],
  ] as const)("a lone %s of level %d has the official slots", (name, level, spellcasting, expected) => {
    expect(slots(calculate([pcClass(name, level, spellcasting)]))).toEqual(expected);
  });

  test("a multiclass sum rounds each half or third caster down unless the class rounds up", () => {
    const seer = pcClass("Seer", 2, casting("full"));
    const knight = calculate([pcClass("Eldritch Knight", 7, casting("third")), seer]);
    expect(knight.effectiveCasterLevel).toBe(4);
    expect(slots(knight)).toEqual({ 1: 4, 2: 3 });
    expect(knight.spellPreparation[0].maxLevel).toBe(2);
    const paladin = (roundUp: boolean) => calculate([pcClass("Paladin", 5, casting("half", { roundUp })), seer]);
    expect(slots(paladin(false))).toEqual({ 1: 4, 2: 3 });
    expect(slots(paladin(true))).toEqual({ 1: 4, 2: 3, 3: 2 });
  });

  test("a subclass block casts only for a class that does not cast itself", () => {
    const subclassSpellcasting = casting("third", { ability: "int" });
    const withClass = (spellcasting?: PcCatalogSpellcastingRules) =>
      calculate([pcClass("Warden", 6, undefined, { rules: { spellcasting, subclassSpellcasting } })]);
    for (const sheet of [withClass(), withClass(casting("none"))]) {
      expect(sheet.effectiveCasterLevel).toBe(2);
      expect(sheet.spells[0].ability).toBe("int");
    }
    const caster = withClass(casting("full", { ability: "wis" }));
    expect(caster.effectiveCasterLevel).toBe(6);
    expect(caster.spells[0]).toMatchObject({ ability: "wis", dc: 14, attack: 6 });
  });

  test("a custom slot table applies alone and beside pact slots, and adds its weight in a multiclass", () => {
    const custom = (multiclassWeight?: number) =>
      pcClass("Chronomancer", 3, casting("custom", { slotsByLevel: [[1], [1, 0, 1], [2, 0, 1, 0]], multiclassWeight }));
    const alone = calculate([custom()]);
    expect(slots(alone)).toEqual({ 1: 2, 3: 1 });
    expect(eligible(alone)).toEqual([0, 1, 2, 3]);
    expect(slots(calculate([{ ...custom(), level: 9 }]))).toEqual({ 1: 2, 3: 1 });
    expect(slots(calculate([custom(), pcClass("Binder", 1, casting("pact"))]))).toEqual({ 1: 2, 3: 1 });

    const seer = pcClass("Seer", 2, casting("full"));
    expect(slots(calculate([custom(2 / 3), seer]))).toEqual({ 1: 4, 2: 3 });
    expect(slots(calculate([custom(), seer]))).toEqual({ 1: 3 });
  });

  test("pact slots come from the class's table, or the Warlock table without one", () => {
    const pact = (sheet: PcCalculatedSheet) => sheet.pools.filter(pool => pool.kind === "pact").map(pool => [pool.capacity, pool.slotLevel]);
    const binder = calculate([pcClass("Binder", 2, casting("pact", { pactByLevel: [{ slots: 0, slotLevel: 1 }, { slots: 3, slotLevel: 2 }] }))]);
    expect(pact(binder)).toEqual([[3, 2]]);
    expect(eligible(binder)).toEqual([0, 1, 2]);
    expect(pact(calculate([pcClass("Binder", 11, casting("pact"))]))).toEqual([[3, 5]]);
  });

  test("the spell count comes from the table, then the formula, and cantrips known from their own table", () => {
    const preparation = (level: number, extra: Partial<PcCatalogSpellcastingRules>) =>
      calculate([pcClass("Cleric", level, casting("half", extra))]).spellPreparation[0];
    const countFormula = { ability: "wis", levelFactor: 0.5 } as const;
    expect(preparation(5, { countFormula })).toMatchObject({ limit: 5 });
    expect(preparation(2, { countFormula: { ability: "str", levelFactor: 0 } })).toMatchObject({ limit: 1 });
    expect(preparation(5, { countFormula, countByLevel: [1, 2, 3, 4, 7] })).toMatchObject({ limit: 7 });
    expect(preparation(5, {}).limit).toBeUndefined();
    expect(preparation(1, { cantripsByLevel: [2, 2, 3] })).toMatchObject({ cantripLimit: 2, maxLevel: 0 });
  });

  test("a scaled pool follows its level and never shows more spent than its capacity", () => {
    const id = "runes" as PcManualPoolId;
    const runes = (level: number, scaling: PcPoolDefinition["scaling"], spent = 0) => calculate(
      [pcClass("Runeguard", level, casting("half")), pcClass("Fighter", 2)],
      { pools: [{ id, label: "Rune Charges", capacity: 99, scaling, source: { name: "Runeguard" }, recovery: [] }] }, { [id]: spent },
    ).pools.find(pool => pool.id === id);
    const classId = "Runeguard" as PcClass["id"];
    const doubled = { kind: "formula", by: "classLevel", factor: 2, classId } as const;
    expect(runes(4, doubled, 7)).toMatchObject({ capacity: 8, spent: 7, current: 1 });
    expect(runes(3, doubled, 7)).toMatchObject({ capacity: 6, spent: 6, current: 0 });

    expect(runes(3, { kind: "fixed", amount: 4 })).toMatchObject({ capacity: 4 });
    expect(runes(3, { kind: "table", by: "characterLevel", table: [1, 1, 2, 2, 3] })).toMatchObject({ capacity: 3 });
    expect(runes(3, { kind: "table", by: "classLevel", classId, table: [1, 1, 2, 2, 3] })).toMatchObject({ capacity: 2 });
    expect(runes(3, { kind: "formula", by: "proficiency", factor: 1, plus: -1, ability: "wis" })).toMatchObject({ capacity: 5 });
    expect(runes(3, { kind: "formula", by: "characterLevel", factor: 0, ability: "str", minimum: 1 })).toMatchObject({ capacity: 1 });
  });

  test("a build cannot scale a pool with the level of a class it does not have", () => {
    const build = (classId?: string): PcBuild => ({
      ...initialPcBuild(entity), classes: [pcClass("Runeguard", 3)], levels: classRecords(pcClass("Runeguard", 3)),
      pools: [{
        id: "runes" as PcManualPoolId, label: "Rune Charges", capacity: 0, source: { name: "Runeguard" }, recovery: [],
        scaling: { kind: "formula", by: "classLevel", factor: 2, classId: classId as PcClass["id"] | undefined },
      }],
    });
    expect(validatePcBuild(build("Runeguard"))).toEqual([]);
    for (const classId of [undefined, "Gone"]) {
      expect(validatePcBuild(build(classId))).toEqual([expect.objectContaining({ field: "pools.scaling.classId" })]);
    }
  });
});
