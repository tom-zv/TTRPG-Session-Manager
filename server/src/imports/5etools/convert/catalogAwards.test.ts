import { expect, test } from "vitest";
import { masteryAwards, masteryKinds } from "./catalogAwards.js";

const weapon = { source: "XPHB", weaponCategory: "martial", mastery: ["Topple|XPHB"] };
const items = { baseitem: [
  ...["Musket", "Pistol", "Handaxe", "Longbow", "Maul"].map(name => ({ ...weapon, name })),
  ...["Quarterstaff", "Wooden Staff", "Staff"].map(name => ({ ...weapon, name, weaponCategory: "simple" })),
  { ...weapon, name: "Magic Axe", rarity: "rare" }, { ...weapon, name: "Old Axe", source: "PHB" },
  { ...weapon, name: "No mastery", mastery: [] }, { ...weapon, name: "Other", weaponCategory: "other" },
] };
const kinds = masteryKinds(items);

test("every resolved class gets the same kinds and only increases to its printed totals", () => {
  expect(kinds.map(kind => kind.value)).toEqual([
    "weapon:handaxe", "weapon:longbow", "weapon:maul", "weapon:musket", "weapon:pistol", "weapon:quarterstaff",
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
    expect(choices.map(choice => [choice.level, choice.count]), owner).toEqual(expected);
    expect(new Set(choices.map(choice => choice.key)).size).toBe(expected.length);
    for (const choice of choices) expect(choice).toMatchObject({ kind: "proficiency", mastery: true, values: kinds });
  }
});

test("missing fields grant nothing and malformed or impossible progressions never grant partial awards", () => {
  expect(masteryAwards("class:monk|xphb", {}, kinds)).toEqual({ choices: [] });
  for (const progression of [{ 1: 2, 4: 1 }, { 1: 1, 21: 2 }, { 1: 2.5 }, { 1: "2" }, [1], {}, { 1: 7 }]) {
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
