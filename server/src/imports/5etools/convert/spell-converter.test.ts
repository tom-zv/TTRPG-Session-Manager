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
      ["save:constitution", "save:wisdom", "condition:frightened", "condition:incapacitated", "condition:unconscious", "condition:stunned"]],
  ])("corrects $name", (spell, expected) => {
    const before = structuredClone(spell);
    expect(tags(spell).sort()).toEqual([...expected].sort());
    expect(spell).toEqual(before);
  });

  // The effect adds its own conditions, so only the corrected field tells what became of the source's.
  const field = (type: string, spell: FiveEToolsSpell) => tags(spell).filter(tag => tag.startsWith(`${type}:`));
  const symbol = record("Symbol", 329, { savingThrow: ["constitution", "wisdom", "intelligence"] });
  const uncorrected = ["save:constitution", "save:wisdom", "save:intelligence"];

  test.each<[string, FiveEToolsSpell]>([
    ["another book", { ...symbol, source: "PHB" }],
    ["homebrew", { ...symbol, source: "homebrew" }],
    ["another printing", { ...symbol, page: 330 }],
  ])("leaves %s alone", (_case, spell) => {
    expect(field("save", spell)).toEqual(uncorrected);
  });

  test("keeps a field upstream has since changed", () => {
    expect(field("save", { ...symbol, savingThrow: ["intelligence"] })).toEqual(["save:intelligence"]);
    expect(field("attack", record("Conjure Fey", 255, { spellAttack: ["R"] }))).toEqual(["attack:ranged"]);
    expect(tags(record("Demiplane", 261, { conditionInflict: ["restrained"] }))).toContain("condition:restrained");
  });
});

test("a cast the format refuses leaves the steps out with a warning, and keeps the effect", () => {
  const odd = record("Odd Hex", 1, {
    source: "homebrew", range: { type: "point", distance: { type: "feet", amount: 60 } },
    duration: [{ type: "timed", duration: { type: "minute", amount: 1 } }],
    entries: ["One creature you can see within range must succeed on a Wisdom saving throw or take {@damage 3d1} Psychic damage and have the {@condition Stunned|XPHB} condition for the duration."],
  });
  const { spell, warnings } = transform5eToolsSpell(odd);
  expect(spell.cast_rules).toMatchObject({ steps: [], effect: { conditions: [{ name: "stunned" }] } });
  expect(warnings).toContainEqual(expect.stringMatching(/cast\.steps\.0\.results\.0\.amount\.dice\.sides/));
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
