import { classDc, pcDc } from "./pcDc.js";
import { spellAttackBonus, weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { expect, test } from "vitest";
import type { PcBuild, PcClass, PcClassId, PcInventoryRow, PcRulesClass, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcEffectSources } from "../../dnd5e/effects/suggestions.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import { pcCastingItem, type PcCastingItem } from "./pcCastingItems.js";

const pc: DnD5eEntityDetails = {
  templateId: 7, name: "Calla", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 15,
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 16, cha: 16 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

function focus(castingItem: PcCastingItem, bonus = 2): PcInventoryRow {
  return { name: "A gift", rowId: castingItem, itemId: 78 + castingItem.length * 100 + castingItem.charCodeAt(0), item: { name: "A gift", source: "TCE" }, copy: { attuned: true }, equipped: true, quantity: 1,
    rules: { castingItem, requiresAttunement: true, effects: castingItem === "concertina" ? [{ kind: "add", to: "dc", amount: bonus, only: { purpose: "spell" } }]
      : [spellAttackBonus(bonus), { kind: "add", to: "dc", amount: bonus, only: { purpose: "spell" } }] } };
}

const caster = (name: string, catalogId: number): PcClass => ({
  id: name as PcClassId, level: 3, hitDie: 8, origin: { name, catalogId, choices: [], book: name === "Artificer" ? "EFA" : "XPHB" },
  ...(name === "Artificer" ? { rules: { spellcasting: { progression: "half", preparation: "prepared", ability: "int", roundUp: true } } }
    : { rulesClass: name.toLowerCase() as PcRulesClass }),
});

function result(classes: PcClass[], items: PcInventoryRow[]) {
  const build: PcBuild = { ...initialPcBuild(pc), classes,
    spellSources: classes.map(({ id: classId, origin: { name, catalogId } }, i) => ({
      origin: { name, catalogId }, classId, id: name as PcSpellSourceId,
      spells: [{ id: name as PcSpellId, spellId: i + 1, name: "Ice", level: 1, availability: "alwaysPrepared" },
        { id: `${name}-override` as PcSpellId, spellId: i + 10, name: "Storm", level: 1, availability: "alwaysPrepared", attackOverride: 9, dcOverride: 10 }],
    })),
  };
  const calculated = calculatePcSheet(pc, build, initialPcPlayState(), items);
  const { grants, spells: castings } = pcEffectSources({ build, calculated, inventory: { items, revision: 1 } });
  return { ...calculated, grants, castings };
}

test.each([
  ["Druid", "sickle"], ["Ranger", "sickle"], ["Wizard", "grimoire"], ["Artificer", "tool"], ["Bard", "drum"],
  ["Sorcerer", "vial"], ["Warlock", "rod"], ["Bard", "concertina"],
] as const)("%s spells benefit from the %s in both multiclass orders", (name, kind) => {
  const owner = caster(name, 33);
  const other = caster(kind === "sickle" ? "Wizard" : "Druid", 34);
  for (const order of [[owner, other], [other, owner]]) {
    const { spells, grants, castings } = result(order, [focus(kind)]);
    for (const [index, entry] of order.entries()) {
      const dc = entry === owner ? 16 : 14;
      const attack = entry === owner && kind !== "concertina" ? 8 : 6;
      expect(spells.find(spell => spell.sourceId === String(entry.id))).toMatchObject({ attack, dc });
      expect(grants.get(`local:option:${entry.origin.catalogId}`)?.dc).toBe(dc);
      expect(castings.get(index + 1)?.dc).toBe(dc);
      expect(castings.get(index + 10)?.dc).toBe(10);
    }
    expect(spells.filter(spell => spell.name === "Storm")).toMatchObject([{ attack: 9 }, { attack: 9 }]);
  }
});

// Existing saves with the imported casting rules. No creation or level-up decisions here.
function ranger(name: string, book: string, marked = true): PcClass {
  const entry = caster(name, 33);
  return { ...entry, origin: { ...entry.origin, book, applied: marked ? ["effect.ranger=" + name] : [] },
    rules: { spellcasting: { progression: "half", preparation: "prepared", ability: "wis", roundUp: true } } };
}

test.each(["Ranger", "Hunter", "Demon Hunter"])("a Moon Sickle follows the marked %s and only its spells", name => {
  const owner = ranger(name, name === "Ranger" ? "XPHB" : "WoW");
  const wizard = caster("Wizard", 34);
  for (const bonus of [1, 2, 3]) {
    const row = focus("sickle", bonus);
    for (const order of [[owner], [owner, wizard], [wizard, owner]]) {
      const { spells, grants, castings } = result(order, [row]);
      for (const [index, entry] of order.entries()) {
        const attack = (order.length === 1 ? 5 : 6) + (entry === owner ? bonus : 0);
        expect(spells.find(spell => spell.id === String(entry.id))).toMatchObject({ attack, dc: attack + 8 });
        expect(grants.get(`local:option:${entry.origin.catalogId}`)?.dc).toBe(attack + 8);
        expect(castings.get(index + 1)?.dc).toBe(attack + 8);
        expect(castings.get(index + 10)?.dc).toBe(10);
        expect(spells.find(spell => spell.id === `${entry.id}-override`)).toMatchObject({ attack: 9, dc: 10 });
      }
    }
    const hidden = { ...owner, origin: { ...owner.origin, catalogId: undefined } };
    expect(result([hidden], [row]).spells[0]).toMatchObject({ attack: 5 + bonus, dc: 13 + bonus });
  }
});

test("the Moon Sickle keeps earlier Rangers and Druids but rejects namesakes and unlinked weapons", () => {
  const row = focus("sickle");
  for (const name of ["Ranger", "Druid"]) {
    const entry = caster(name, 33);
    entry.origin.book = "PHB";
    expect(result([entry], [row]).spells[0]).toMatchObject({ attack: 7, dc: 15 });
  }
  for (const name of ["Ranger", "Hunter", "Demon Hunter"]) {
    const custom = ranger(name, name === "Ranger" ? "homebrew" : "WoW", false);
    expect(result([custom], [row]).itemModifiers).toEqual([]);
    expect(result([{ ...custom, origin: { name } }], [row]).itemModifiers).toEqual([]);
  }
  const hunter = ranger("Hunter", "WoW");
  expect(result([hunter], [{ ...row, name: "+2 Moon Sickle", itemId: undefined, item: undefined, rules: undefined }]).itemModifiers).toEqual([]);
});

test.each([["Druid", "sickle"], ["Paladin", "devout"], ["Warlock", "rod"]] as const)(
  "an unmarked Warcraft %s keeps its linked %s bonus but a typed namesake gets none", (name, item) => {
    const owner = caster(name, 33);
    owner.origin.book = "WoW";
    expect(result([owner], [focus(item)]).spells[0]).toMatchObject({ attack: 7, dc: 15 });
    delete owner.origin.catalogId;
    expect(result([owner], [focus(item)]).spells[0]).toMatchObject({ attack: 5, dc: 13 });
  },
);

test.each([
  ["Priest", "cleric", "effect.cleric=WoW", "devout"],
  ["Death Knight", "paladin", "effect.paladin=deathKnight", "devout"],
  ["Evoker", "sorcerer", "effect.sorcerer=WoW", "vial"],
  ["Mage", "wizard", "effect.wizard=mage", "grimoire"],
  ["Warlock", "warlock", "effect.warlock=WoW", "rod"],
] as const)("a marked %s gets the %s bonus with the same spell scope", (name, rulesClass, mark, item) => {
  const owner = { ...caster(name, 33), rulesClass };
  owner.origin.book = "WoW";
  const other = caster("Druid", 34);
  const bonuses = () => result([owner, other], [focus(item)]).spells.filter(spell => spell.name === "Ice")
    .map(({ attack, dc }) => [attack, dc]);
  const expected = [[8, 16], item === "devout" ? [8, 16] : [6, 14]];
  expect(bonuses()).toEqual(name === "Warlock" ? expected : [[6, 14], [6, 14]]);
  owner.origin.applied = ["effect.warcraft=azerothClass"];
  expect(bonuses()).toEqual(expected);
  owner.origin = { name, applied: [mark] };
  expect(bonuses()).toEqual(expected);
});

test("a worn and attuned Amulet affects all spells and stacks once with an applicable class bonus", () => {
  const classes = [caster("Paladin", 33), caster("Druid", 34)];
  const amulet = focus("devout");
  const sickle = focus("sickle", 1);
  const bonuses = (row: PcInventoryRow) => {
    const { spells, grants, castings } = result(classes, [row, sickle]);
    return [spells[0].attack, spells[0].dc, castings.get(1)?.dc,
      spells[2].attack, spells[2].dc, grants.get("local:option:34")?.dc];
  };
  expect(bonuses(amulet)).toEqual([8, 16, 16, 9, 17, 17]);
  expect(bonuses({ ...amulet, equipped: false })).toEqual([6, 14, 14, 7, 15, 15]);
  expect(bonuses({ ...amulet, copy: undefined })).toEqual([6, 14, 14, 7, 15, 15]);
  expect(bonuses({ ...amulet, itemId: undefined, item: undefined, rules: undefined })).toEqual([6, 14, 14, 7, 15, 15]);
  expect(bonuses(amulet)).toEqual([8, 16, 16, 9, 17, 17]);
});

test("no qualifying class, no Amulet bonus, and a weapon or book in the pack gives no bonus", () => {
  const classes = [caster("Wizard", 33), caster("Druid", 34)];
  const { spells, itemModifiers } = result(classes, [focus("devout"), { ...focus("grimoire"), equipped: false },
    { ...focus("sickle"), copy: undefined }]);
  expect(itemModifiers).toEqual([]);
  expect(spells[0]).toMatchObject({ attack: 6, dc: 14 });
  expect(spells[2]).toMatchObject({ attack: 6, dc: 14 });
});

test("a manual namesake cannot activate an imported bonus and a manual global effect stays global", () => {
  expect(pcCastingItem("named:+2 moon sickle|custom")).toBeUndefined();
  expect(pcCastingItem("+2 Moon Sickle")).toBeUndefined();
  const manual = caster("Druid", 33);
  delete manual.origin.catalogId;
  const classes = [manual, caster("Wizard", 34)];
  const row = focus("sickle");
  expect(result(classes, [row]).itemModifiers).toEqual([]);
  expect(result(classes, [{ ...row, name: "+2 Moon Sickle", rules: { effects: [{ kind: "add", to: "dc", amount: 1, only: { purpose: "spell" } }] } }])
    .spells.map(spell => spell.dc)).toEqual([15, 10, 15, 10]);
});

test("a class-only bonus cannot change a wand DC or replace the item's own fixed numbers", () => {
  const wand: PcInventoryRow = { name: "Wand", rowId: "wand", itemId: 42, item: { name: "Wand", source: "HB" }, equipped: true, quantity: 1,
    rules: { effects: [
      { kind: "spell", name: "Cloud", spellId: 21, cost: { kind: "atWill" } },
      { kind: "spell", name: "Gust", spellId: 22, cost: { kind: "atWill" }, saveDc: 17, attackBonus: 9 },
      spellAttackBonus(1), { kind: "add", to: "dc", amount: 1, only: { purpose: "spell" } },
    ] } };
  const { spells, castings, itemSpells } = result([caster("Wizard", 33)], [focus("grimoire"), wand]);
  expect(spells[0]).toMatchObject({ attack: 8, dc: 16 });
  expect(itemSpells[0]).toMatchObject({ attack: 6, dc: 14 });
  expect(itemSpells[0].spells[1]).toMatchObject({ saveDc: 17, attackBonus: 9 });
  expect(castings.get(21)?.dc).toBe(14);
  expect(castings.get(22)?.dc).toBe(17);
});

test("a Moon Sickle adds to its own attack for its wielder, and to none of their other weapons", () => {
  const weapon = { name: "Sickle", damage: { dice: "1d4", type: "slashing" }, weaponCategory: "simple" };
  const sickle = focus("sickle", 3), plain: PcInventoryRow = { name: "Sickle", rowId: "plain", itemId: 5, equipped: true, quantity: 1, rules: { weapon } };
  const held: PcInventoryRow = { ...sickle, rules: { ...sickle.rules!, weapon, effects: [...sickle.rules!.effects!, ...weaponBonus(3)] } };
  const { suggestedAttacks } = result([caster("Druid", 33)], [held, plain]);
  expect(suggestedAttacks.map(({ damageValues }) => damageValues[0].expression)).toEqual(["1d4+3", "1d4"]);
  expect(suggestedAttacks[0].attackCard?.counts).toEqual([expect.objectContaining({ source: "A gift", amount: 3 })]);
});

test("without a sample spell the class DC still includes its focus, its own typed total and only its running changes", () => {
  const druid = caster("Druid", 33), wizard = caster("Wizard", 34);
  const build: PcBuild = { ...initialPcBuild(pc), classes: [druid, wizard], spellSources: [] };
  const calculated = calculatePcSheet(pc, build, initialPcPlayState(), [focus("sickle")]);
  calculated.rolls.push({ source: "Tree of Life", running: true, rows: [{ kind: "add", to: "dc", amount: 1, only: { purpose: "druid" } }] });
  expect(classDc(build, calculated, druid, "wis")).toBe(17);
  expect(classDc(build, calculated, wizard, "int")).toBe(14);
  expect(pcDc(calculated, { ability: "wis" }).total).toBe(14);
  build.spellSources.push({ id: "list" as PcSpellSourceId, origin: druid.origin, classId: druid.id, spells: [], dcOverride: 18 });
  expect(classDc(build, calculated, druid, "wis")).toBe(19);
});

test("copies of one linked focus add its DC once even after a rename", () => {
  const focusOne = focus("grimoire");
  const { spells } = result([caster("Wizard", 45)], [focusOne, { ...focusOne, rowId: "copy", name: "Second copy" }]);
  expect(spells[0].dc).toBe(15);
  expect(spells[0].dcCard?.lost).toMatchObject([{ source: "Second copy" }]);
});
