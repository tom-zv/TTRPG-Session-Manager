import { expect, test } from "vitest";
import { masteryAwards, masteryKinds, schoolAwards } from "./catalogAwards.js";

const weapon = { source: "XPHB", type: "M|XPHB", weaponCategory: "martial", mastery: ["Topple|XPHB"] };
const items = { baseitem: [
  ...["Handaxe", "Javelin", "Maul"].map(name => ({ ...weapon, name })),
  ...["Musket", "Pistol", "Longbow"].map(name => ({ ...weapon, name, type: "R|XPHB" })),
  ...["Quarterstaff", "Wooden Staff", "Staff"].map(name => ({ ...weapon, name, weaponCategory: "simple" })),
  { ...weapon, name: "Magic Axe", rarity: "rare" }, { ...weapon, name: "Old Axe", source: "PHB" },
  { ...weapon, name: "No mastery", mastery: [] }, { ...weapon, name: "Other", weaponCategory: "other" },
] };
const kinds = masteryKinds(items);
const melee = masteryKinds(items, true);

test("Barbarian and the WoW Shaman are offered melee kinds, thrown ones included; every other owner keeps the ranged ones", () => {
  expect(melee.map(kind => kind.value)).toEqual(["weapon:handaxe", "weapon:javelin", "weapon:maul", "weapon:quarterstaff"]);
  const offered = (key: string) => masteryAwards(key, { itemMasteriesProgression: { 1: 2 } }, kinds, melee).choices.map(choice => choice.values);
  for (const key of ["class:barbarian|xphb", "class:shaman|wow"]) expect(offered(key)).toEqual([melee]);
  for (const key of ["class:fighter|xphb", "class:rogue|xphb", "class:warrior|wow"]) expect(offered(key)).toEqual([kinds]);
});

test("every resolved class gets the same kinds and only increases to its printed totals", () => {
  expect(kinds.map(kind => kind.value)).toEqual([
    "weapon:handaxe", "weapon:javelin", "weapon:longbow", "weapon:maul", "weapon:musket", "weapon:pistol", "weapon:quarterstaff",
  ]);
  const fighter = { 1: 3, 4: 4, 10: 5, 16: 6 };
  const barbarian = { 1: 2, 4: 3, 10: 4 };
  const once = { 1: 2 };
  for (const [owner, totals] of Object.entries({
    "fighter|xphb": fighter, "warrior|wow": fighter, "barbarian|xphb": barbarian, "shaman|wow": barbarian,
    "paladin|xphb": once, "ranger|xphb": once, "rogue|xphb": once, "death knight|wow": once,
    "paladin|wow": once, "demon hunter|wow": once, "hunter|wow": once, "rogue|wow": once,
    "another|new": { 2: 1, 3: 1, 6: 3 },
  })) {
    const { choices } = masteryAwards(`class:${owner}`, { itemMasteriesProgression: totals }, kinds);
    const expected = totals === fighter ? [[1, 3], [4, 1], [10, 1], [16, 1]]
      : totals === barbarian ? [[1, 2], [4, 1], [10, 1]] : totals === once ? [[1, 2]] : [[2, 1], [6, 2]];
    expect(choices.map(choice => [choice.level, choice.count])).toEqual(expected);
    expect(new Set(choices.map(choice => choice.key)).size).toBe(expected.length);
    for (const choice of choices) expect(choice).toMatchObject({ kind: "proficiency", mastery: true, values: kinds });
  }
});

test("missing fields grant nothing and malformed or impossible progressions never grant partial awards", () => {
  expect(masteryAwards("class:monk|xphb", {}, kinds)).toEqual({ choices: [] });
  for (const progression of [{ 1: 2, 4: 1 }, { 1: 1, 21: 2 }, { 1: 2.5 }, { 1: "2" }, [1], {}, { 1: 8 }]) {
    expect(masteryAwards("class:test|x", { itemMasteriesProgression: progression }, kinds))
      .toEqual({ choices: [], diagnostic: expect.any(String) });
  }
  expect(masteryAwards("class:test|x", { itemMasteriesProgression: { 1: 2 } }, masteryKinds(undefined)))
    .toEqual({ choices: [], diagnostic: expect.any(String) });
});

test("only XPHB Weapon Master adds one ungated pick alongside its ability increase", () => {
  const feat = { ability: [{ choose: { from: ["str", "dex"] } }] };
  const original = structuredClone(feat);
  const awards = () => masteryAwards("feat:weapon master|xphb", feat, kinds);
  const result = awards();
  expect(result.choices).toEqual([{
    kind: "proficiency", mastery: true, key: "weapon-mastery", count: 1, values: kinds, label: "Weapon Mastery",
  }]);
  expect(awards()).toEqual(result);
  expect(feat).toEqual(original);
  expect(masteryAwards("feat:weapon master|phb", feat, kinds).choices).toEqual([]);
  expect(masteryAwards("feat:weapon master|xphb", feat, []).diagnostic).toBeTruthy();
});

function schoolRows(name: string, source: string, code: string, title: string) {
  const suffix = `|Wizard|XPHB|${name}|${source}|3`;
  const uid = (label: string) => label + suffix + (source === "AU" ? "|AU" : "");
  const key = "subclass:" + `${name}|Wizard|XPHB|${source}`.toLowerCase();
  const introKey = "subclassFeature:" + (name + suffix + "|" + source).toLowerCase();
  const featureKey = "subclassFeature:" + (title + suffix + "|" + source).toLowerCase();
  const pick = (ranks: string) => ({ choose: `level=0;${ranks}|class=Wizard|school=${code}` });
  const known = {
    3: [pick("1;2"), pick("1;2")], 5: [pick("1;2;3")], 7: [pick("1;2;3;4")], 9: [pick("1;2;3;4;5")],
    11: [pick("1;2;3;4;5;6")], 13: [pick("1;2;3;4;5;6;7")], 15: [pick("1;2;3;4;5;6;7;8")],
    17: [pick("1;2;3;4;5;6;7;8;9")],
  };
  const rows: Record<string, Record<string, unknown>> = {
    [key]: { subclassFeatures: [uid(name)], additionalSpells: [{ known }] },
    [introKey]: { entries: [{ type: "refSubclassFeature", subclassFeature: uid(title) }] },
    [featureKey]: { entries: [`Choose two {@filter Wizard spells|spells|level=0;1;2|class=Wizard|school=${code}}.`] },
  };
  return { key, rows, known, introKey, featureKey, lookup: (id: string) => rows[id] };
}

test.each([
  ["Abjurer", "XPHB", "A", "Abjuration"], ["Diviner", "XPHB", "D", "Divination"],
  ["Evoker", "XPHB", "V", "Evocation"], ["Illusionist", "XPHB", "I", "Illusion"],
  ["Conjurer", "AU", "C", "Conjuration"], ["Enchanter", "AU", "E", "Enchantment"],
  ["Necromancer", "AU", "N", "Necromancy"], ["Transmuter", "AU", "T", "Transmutation"],
])("%s groups the two initial book picks and gates later picks at the Wizard rank", (name, source, code, school) => {
  const { key, rows, lookup, featureKey } = schoolRows(name, source, code, school + " Savant");
  const original = structuredClone(rows);
  const result = schoolAwards(key, lookup);
  expect(result?.superseded).toEqual({ featureKey, choiceKey: "spell-rule-1-1" });
  expect(result?.additionalSpells).toEqual([]);
  expect(result?.choices.map(c => [c.level, c.count, c.filter.levels?.at(-1)])).toEqual([
    [3, 2, 2], [5, 1, 3], [7, 1, 4], [9, 1, 5], [11, 1, 6], [13, 1, 7], [15, 1, 8], [17, 1, 9],
  ]);
  expect(new Set(result?.choices.map(choice => choice.key)).size).toBe(8);
  for (const choice of result?.choices ?? []) {
    expect(choice).toMatchObject({ kind: "spell", destination: "book", filter: {
      schools: [school.toLowerCase()], classes: ["Wizard"], levels: [1, 2, 3, 4, 5, 6, 7, 8, 9].slice(0, choice.filter.levels?.at(-1)),
    } });
  }
  expect(schoolAwards(key, lookup)).toEqual(result);
  expect(rows).toEqual(original);
});

test("Illusionist keeps Minor Illusion, independent filters and prepared spells", () => {
  const { key, rows, known, lookup } = schoolRows("Illusionist", "XPHB", "I", "Illusion Savant");
  const other = ["minor illusion|xphb#c", { choose: "class=Bard" }];
  const prepared = { 6: ["summon beast|xphb", "summon fey|xphb"] };
  rows[key].additionalSpells = [{ known: { ...known, 3: [...other, ...known[3]] }, prepared }];
  expect(schoolAwards(key, lookup)?.additionalSpells).toEqual([{ known: { 3: other }, prepared }]);
  expect(schoolAwards("feat:illusionist|xphb", lookup)).toBeUndefined();
});

test("WoW Mage pairs only with the original Evoker groups and reference", () => {
  const { key, rows, lookup, known } = schoolRows("Evoker", "XPHB", "V", "Evocation Savant");
  const copy = "subclass:evoker|mage|wow|wow";
  rows[copy] = structuredClone(rows[key]);
  expect(schoolAwards(copy, lookup)?.choices).toHaveLength(8);
  expect(schoolAwards(copy, lookup)).toEqual(schoolAwards(key, lookup));
  rows[copy].subclassFeatures = [];
  expect(schoolAwards(copy, lookup)).toBeUndefined();
  rows[copy] = { ...rows[key], additionalSpells: [{ known, prepared: {} }] };
  expect(schoolAwards(copy, lookup)).toBeUndefined();
});

test("a missing link, changed inferred prompt or late rank mismatch leaves the entire pair untouched", () => {
  const { key, rows, lookup, introKey, featureKey, known } = schoolRows("Diviner", "XPHB", "D", "Divination Savant");
  for (const missing of [introKey, featureKey]) {
    expect(schoolAwards(key, id => id === missing ? undefined : lookup(id))).toBeUndefined();
  }
  const original = structuredClone(rows);
  rows[introKey].entries = [];
  expect(schoolAwards(key, lookup)).toBeUndefined();
  rows[introKey] = original[introKey];
  rows[featureKey].entries = ["Choose two {@filter Wizard spells|spells|level=0;1;2|class=Wizard|school=I}."];
  expect(schoolAwards(key, lookup)).toBeUndefined();
  rows[featureKey] = original[featureKey];
  known[17] = known[15];
  const changed = structuredClone(rows);
  expect(schoolAwards(key, lookup)).toBeUndefined();
  expect(rows).toEqual(changed);
});
