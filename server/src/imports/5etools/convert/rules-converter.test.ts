import { describe, expect, test } from "vitest";
import { createSourceFilter, defaultExclusions } from "./source-filter.js";
import { buildRuleLookup } from "./replacements.js";
import { buildRulesImportPlan, readRuleRecords, RULE_FILES } from "./rules-converter.js";
import { render5eToolsText, renderEntryBlocks } from "./text-renderer.js";

type Json = Record<string, unknown>;

const rule = (name: string, source: string, more: Json = {}): Json => ({ name, source, page: 10, entries: [`${name} rules.`], ...more });
const reprinted = (uid: string) => ({ reprintedAs: [uid] });

/** The smallest upstream files with a record of every kind. */
const upstream = (): Record<string, Json> => ({
  "conditionsdiseases.json": {
    condition: [
      rule("Prone", "PHB", reprinted("Prone|XPHB")),
      rule("Prone", "XPHB", { page: 373, entries: ["While {@condition Prone|XPHB}:", { type: "list", items: ["Crawl.", "See {@spell Light|XPHB}."] }] }),
      rule("Stunned", "PHB", reprinted("Stunned|XPHB")), rule("Stunned", "XPHB"),
    ],
    status: [rule("Concentration", "XPHB")],
  },
  "actions.json": {
    action: [
      rule("Dodge", "PHB", reprinted("Dodge|XPHB")),
      rule("Dodge", "XPHB", { page: 366, time: [{ number: 1, unit: "action" }, { number: 1, unit: "bonus" }] }),
      rule("Don or Doff a Shield", "XPHB", { time: ["Free"] }),
      rule("Cast a Spell", "PHB", reprinted("Magic|XPHB")), rule("Magic", "XPHB"),
      rule("Overrun", "DMG"),
    ],
  },
  "skills.json": { skill: [rule("Stealth", "XPHB", { ability: "dex" })] },
  "senses.json": { sense: [rule("Tremorsense", "MM", reprinted("Tremorsense|XPHB")), rule("Tremorsense", "XPHB")] },
  "trapshazards.json": { hazard: [rule("Burning", "XPHB")] },
  "items-base.json": {
    itemProperty: [
      { abbreviation: "F", source: "XPHB", page: 214, entries: [{ type: "entries", name: "Finesse", entries: ["Use either."] }] },
      { abbreviation: "S", source: "PHB" },
    ],
    itemMastery: [rule("Topple", "XPHB")],
  },
  "variantrules.json": {
    variantrule: [
      rule("Cone [Area of Effect]", "XPHB", { ruleType: "C" }), rule("Bright Light", "XPHB", { ruleType: "C" }),
      rule("Bonus Rule", "XPHB", { ruleType: "O" }), rule("Player Characters as Lycanthropes", "MM", { ruleType: "O" }),
    ],
  },
});
const filesOf = (files: Record<string, unknown>) => new Map(RULE_FILES.map(file => [file, files[file]]));
const records = (files: Record<string, unknown> = upstream()) => readRuleRecords(filesOf(files));
const everything = createSourceFilter({ exclude: defaultExclusions(["legacy"]), includeReprinted: true });

describe("glossary rows", () => {
  test("hold each core rule of the kept books with its time or ability, page and text", () => {
    const { rows, warnings } = buildRulesImportPlan(records(), createSourceFilter());
    expect(warnings).toEqual([]);
    expect(rows.map(row => `${row.kind} ${row.name}|${row.source}`)).toEqual([
      "condition Prone|XPHB", "condition Stunned|XPHB", "status Concentration|XPHB", "action Dodge|XPHB", "action Don or Doff a Shield|XPHB",
      "action Magic|XPHB", "skill Stealth|XPHB", "sense Tremorsense|XPHB", "hazard Burning|XPHB", "itemProperty Finesse|XPHB",
      "itemMastery Topple|XPHB", "term Cone [Area of Effect]|XPHB", "term Bright Light|XPHB",
    ]);
    expect(rows[0]).toMatchObject({ page: 373, detail: null, body: "While Prone:\n\n- Crawl.\n- See {@spell Light|XPHB}." });
    expect(rows[3]).toMatchObject({ page: 366, detail: "1 action or 1 bonus action", body: "Dodge rules." });
    expect(rows.find(row => row.kind === "skill")?.detail).toBe("Dexterity");
    expect(rows.find(row => row.kind === "itemProperty")?.body).toBe("Use either.");
  });

  test("hold both printings when the selection keeps them", () => {
    const { rows } = buildRulesImportPlan(records(), everything);
    expect(rows.filter(row => row.name === "Prone").map(row => row.source)).toEqual(["PHB", "XPHB"]);
  });

  test.each<[string, (files: Record<string, Json>) => void, RegExp]>([
    ["an empty file", files => { files["actions.json"] = {}; }, /actions\.json has no "action" records/],
    ["an emptied list", files => { files["skills.json"] = { skill: [] }; }, /skills\.json has no "skill" records/],
    ["a row that is no record", files => { (files["senses.json"]!.sense as unknown[]).push("x"); }, /senses\.json sense\[2\] is not an object/],
    ["a row without a book", files => { (files["senses.json"]!.sense as unknown[]).push({ name: "Smell" }); }, /sense\[2\] has no name or no book/],
    ["a row without text", files => { (files["skills.json"]!.skill as unknown[]).push({ name: "Smell", source: "XPHB" }); }, /skill Smell\|XPHB has no text/],
    ["a rule listed twice", files => { (files["skills.json"]!.skill as unknown[]).push(rule("STEALTH", "XPHB")); }, /STEALTH\|XPHB is listed twice/],
    ["a name too long to store", files => { (files["skills.json"]!.skill as unknown[]).push(rule("x".repeat(65), "XPHB")); }, /longer than 64/],
  ])("are not built from %s", (_case, damage, message) => {
    const files = upstream();
    damage(files);
    expect(() => buildRulesImportPlan(records(files), createSourceFilter())).toThrow(message);
  });
});

describe("rule links", () => {
  const text = (value: string, filter = createSourceFilter()) =>
    render5eToolsText(value, { keepTags: ["spell", "item"], links: { rule: buildRuleLookup(records(), filter) } });

  test.each([
    ["no book: the revised printing", "{@action Dodge}", "{@rule Dodge|XPHB|action}"],
    ["the revised book", "{@action dodge|XPHB}", "{@rule Dodge|XPHB|action|dodge}"],
    ["a left-out book, by its reprint", "{@sense Tremorsense|MM}", "{@rule Tremorsense|XPHB|sense}"],
    ["its own words", "{@variantrule Cone [Area of Effect]|XPHB|cones}", "{@rule Cone [Area of Effect]|XPHB|term|cones}"],
    ["a name with small words", "{@action Don or Doff a Shield|XPHB}", "{@rule Don or Doff a Shield|XPHB|action}"],
    ["a property, by its abbreviation", "{@itemProperty F|XPHB|Finesse}", "{@rule Finesse|XPHB|itemProperty}"],
    ["a condition, by its code", "{@condition Prone|XPHB}", "{@condition prone|XPHB|Prone}"],
    ["a condition as written", "{@condition stunned}", "{@condition stunned|XPHB}"],
  ])("name the printing of %s", (_case, value, stored) => expect(text(value)).toBe(stored));

  test.each([
    ["a book's own rule", "{@variantrule player characters as lycanthropes|mm}", "player characters as lycanthropes"],
    ["an optional rule", "{@variantrule Bonus Rule|XPHB}", "Bonus Rule"],
    ["a bare name only the left-out book has", "{@action Cast a Spell}", "Cast a Spell"],
    ["an unknown rule", "{@condition Dizzy|HB}", "Dizzy"],
  ])("leave %s as words", (_case, value, stored) => expect(text(value)).toBe(stored));

  test("keep the printed book when the import does", () => {
    expect(text("{@action Dodge|PHB}, {@action Dodge}, {@condition prone|PHB}", everything))
      .toBe("{@rule Dodge|PHB|action}, {@rule Dodge|XPHB|action}, {@condition prone|PHB}");
  });

  test("do not depend on the books of a single-book run", () => {
    expect(text("{@action Dodge}", createSourceFilter({ only: ["VRGR"] }))).toBe("{@rule Dodge|XPHB|action}");
  });

  test("stand in a table cell and an attack line, never in a label", () => {
    const text = { links: { rule: buildRuleLookup(records(), createSourceFilter()) } };
    expect(renderEntryBlocks([
      { type: "table", colLabels: ["d4", "Effect"], rows: [["1", "{@condition Prone}"]] },
      { type: "entries", name: "{@action Dodge}", entries: ["{@h}7 damage and {@condition prone}."] },
    ], { text, label: {}, warnings: [] })).toBe(
      "| d4 | Effect |\n| 1 | {@condition prone|XPHB|Prone} |\n\n**Dodge.** Hit: 7 damage and {@condition prone|XPHB}.",
    );
  });

  test("stay words around a kept tag", () => {
    expect(render5eToolsText("{@note see {@action Dodge}} {@action Dodge|XPHB|cast {@spell Light}}", {
      keepTags: ["spell"], nested: true, links: { rule: buildRuleLookup(records(), createSourceFilter()) },
    })).toBe("see {@rule Dodge|XPHB|action} cast {@spell Light}");
  });
});
