import { describe, expect, test } from "vitest";
import { transform5eToolsSpell, type FiveEToolsSpell } from "./spell-converter.js";

const record = (name: string, page: number, fields: FiveEToolsSpell = {}): FiveEToolsSpell =>
  ({ name, source: "XPHB", page, level: 6, school: "C", ...fields });

const tags = (spell: FiveEToolsSpell) => transform5eToolsSpell(spell).tags.map(({ tag_type, tag }) => `${tag_type}:${tag}`);

describe("XPHB spell tag corrections", () => {
  // Tag fields as the pinned spells-xphb.json has them.
  test.each<[FiveEToolsSpell, string[]]>([
    [record("Conjure Fey", 255, { damageInflict: ["psychic"], conditionInflict: ["frightened"] }),
      ["damage:psychic", "condition:frightened", "attack:melee"]],
    [record("Contact Other Plane", 255, { damageInflict: ["psychic"], savingThrow: ["intelligence"] }),
      ["damage:psychic", "save:intelligence", "condition:incapacitated"]],
    [record("Demiplane", 261), ["condition:prone"]],
    [record("Earthquake", 267, { conditionInflict: ["prone"], savingThrow: ["constitution", "dexterity"] }),
      ["save:dexterity", "condition:prone"]],
    [record("Eyebite", 270, { conditionInflict: ["frightened", "unconscious"], savingThrow: ["wisdom"] }),
      ["save:wisdom", "condition:frightened", "condition:unconscious", "condition:poisoned"]],
    [record("Otiluke's Freezing Sphere", 302, { damageInflict: ["cold"], savingThrow: ["constitution"] }),
      ["damage:cold", "save:constitution", "condition:restrained"]],
    [record("Symbol", 329, { savingThrow: ["constitution", "wisdom", "intelligence"] }),
      ["save:constitution", "save:wisdom"]],
  ])("corrects $name", (spell, expected) => {
    const before = structuredClone(spell);
    expect(tags(spell)).toEqual(expected);
    expect(spell).toEqual(before);
  });

  const symbol = record("Symbol", 329, { savingThrow: ["constitution", "wisdom", "intelligence"] });
  const uncorrected = ["save:constitution", "save:wisdom", "save:intelligence"];

  test.each<[string, FiveEToolsSpell]>([
    ["another book", { ...symbol, source: "PHB" }],
    ["homebrew", { ...symbol, source: "homebrew" }],
    ["another printing", { ...symbol, page: 330 }],
  ])("leaves %s alone", (_case, spell) => {
    expect(tags(spell)).toEqual(uncorrected);
  });

  test("keeps a field upstream has since changed", () => {
    expect(tags({ ...symbol, savingThrow: ["intelligence"] })).toEqual(["save:intelligence"]);
    expect(tags(record("Conjure Fey", 255, { spellAttack: ["R"] }))).toEqual(["attack:ranged"]);
    expect(tags(record("Demiplane", 261, { conditionInflict: ["restrained"] }))).toEqual(["condition:restrained"]);
  });
});

test.each([
  ["Commune", 251, 252], ["Elemental Weapon", 267, 268], ["Passwall", 304, 303],
] as const)("%s uses its heading page for the pinned XPHB record", (name, page, printed) => {
  expect(transform5eToolsSpell(record(name, page)).spell.page).toBe(printed);
  expect(transform5eToolsSpell(record(name, page, { source: "PHB" })).spell.page).toBe(page);
});

test("Goodberry is cast on self in XPHB, with other ranges left as imported", () => {
  const point = (type: string) => ({ type: "point", distance: { type } });
  const berry = record("Goodberry", 280, { level: 1, range: point("touch") });
  expect(transform5eToolsSpell(berry).spell).toMatchObject({ range_text: "Self", range_feet: null });
  expect(transform5eToolsSpell({ ...berry, source: "PHB" }).spell.range_text).toBe("Touch");
  expect(transform5eToolsSpell({ ...berry, range: point("sight") }).spell.range_text).toBe("Sight");
});
