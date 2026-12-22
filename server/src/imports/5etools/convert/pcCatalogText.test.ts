import { expect, test } from "vitest";
import { pcCatalogFixtureInputs } from "../../../../tests/fixtures/5eToolsPcCatalog.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

test("plain labels keep their clauses and diagnostics while only the adjacent feat guards its section", () => {
  const entries = [
    "While using {@ItemProperty LD|XPHB|Loading}, apply {@itemMastery Push} after the hit.",
    "In {@hazard Extreme Cold|DMG|cold climates}, shelter beside the {@object Eldritch Cannon|TCE|cannon}.",
    "Draw from the {@deck tarokka deck|CoS} once. {@note Only if the GM agrees, and never twice.}",
    "Use {@feat Beacon|XPHB} before {@itemproperty 2H||Two-Handed} or {@mystery fallback}.",
  ];
  const plan = buildPcCatalogImportPlan({
    ...pcCatalogFixtureInputs(),
    feats: { feat: [{ name: "Beacon", source: "XPHB" }, { name: "Reader", source: "XPHB", entries }] },
  }, createSourceFilter({ only: ["XPHB"] }));
  const key = "feat:reader|xphb";
  const reader = plan.rows.find(row => row.key === key)!;
  expect(reader.content.sections).toEqual([
    { text: "While using Loading, apply Push after the hit." },
    { text: "In cold climates, shelter beside the cannon." },
    { text: "Draw from the tarokka deck once. Only if the GM agrees, and never twice." },
    { text: "Use Beacon before Two-Handed or fallback.", requires: [0] },
  ]);
  expect(reader.references).toEqual([{ relation: "mention", target: { kind: "feat", key: "feat:beacon|xphb" } }]);
  expect(reader.content.choices).toEqual([]);
  expect(reader.content.metadata).toEqual({});
  const warnings = plan.unsupported.filter(issue => issue.label === key).map(issue => issue.message);
  for (const tag of ["itemproperty", "itemmastery", "hazard", "object", "deck", "note", "mystery"]) {
    expect(warnings).toContainEqual(expect.stringContaining(`@${tag}`));
  }
});

const feat = (entries: unknown[], extra: Record<string, unknown> = {}) => {
  const plan = buildPcCatalogImportPlan({
    ...pcCatalogFixtureInputs(),
    itemsBase: {
      itemProperty: [{ abbreviation: "F", source: "XPHB", entries: [{ name: "Finesse" }] }, { abbreviation: "T", source: "XPHB", name: "Thrown" }],
    },
    items: { item: [{ name: "Psychic Blade", source: "XPHB", type: "M", weaponCategory: "simple", dmg1: "1d6", dmgType: "Y",
      property: ["F|XPHB", "T|XPHB"], range: "60/120", mastery: [{ uid: "Vex|XPHB" }] }] },
    feats: { feat: [{ name: "Reader", source: "XPHB", entries, ...extra }] },
  }, createSourceFilter({ only: ["XPHB"] }));
  const row = plan.rows.find(candidate => candidate.key === "feat:reader|xphb")!;
  return { row, sections: row.content.sections, warnings: plan.unsupported.filter(issue => issue.label === row.key).map(issue => issue.message) };
};

test("a list, a captioned table with its footnote and nested headings become blocks that keep spell and item links", () => {
  const { sections } = feat([
    { type: "list", items: ["{@item Bell|XPHB}", { type: "list", items: ["{@spell Light}"] }] },
    { type: "entries", name: "Plans Known", entries: ["Choose four.", { type: "entries", name: "Swim.", entries: ["You swim."] }] },
    { type: "table", caption: "Plans", colLabels: ["d6", "Effect"],
      rows: [["1", "{@condition Prone|XPHB}"], [{ type: "cell", roll: { min: 2, max: 6 } }, "{@item Rope|XPHB}"]], footnotes: ["*Once."] },
    { type: "list", style: "list-hang-notitle", items: [{ type: "item", name: "Skill:", entry: "Arcana" }] },
    { type: "entries", name: "Spells", entries: [{ type: "table", caption: "By level", colLabels: ["Level"], rows: [["3"]] }] },
  ]);
  expect(sections).toEqual([
    { text: "- {@item Bell|XPHB}\n- {@spell Light}" },
    { title: "Plans Known", text: "Choose four.\n\n**Swim.** You swim." },
    { text: "Plans\n| d6 | Effect |\n| 1 | Prone |\n| 2-6 | {@item Rope|XPHB} |\n\n*Once." },
    // A top-level hanging list is split into one titled section per field, as backgrounds print it.
    { title: "Skill", text: "Arcana" },
    { title: "Spells", text: "By level\n| Level |\n| 3 |" },
  ]);
});

test("a heading stands alone over a table, and a list item that holds one splits the list", () => {
  const { sections } = feat([
    { type: "entries", entries: [{ type: "entries", name: "Forms", entries: [{ type: "table", caption: "By level", colLabels: ["Level"], rows: [["3"]] }] }] },
    { type: "list", items: ["First.", { type: "item", name: "Second", entries: ["Pick:", { type: "list", items: ["One."] }] }, "Third."] },
  ]);
  expect(sections.map(section => section.text)).toEqual([
    "**Forms.**\n\nBy level\n| Level |\n| 3 |",
    "- First.\n\n**Second.** Pick:\n\n- One.\n\n- Third.",
  ]);
});

test("formulas, stat blocks, quotes and unknown shapes keep their words", () => {
  const { sections, warnings } = feat([
    { type: "abilityDc", name: "Spell", attributes: ["spellcasting"] },
    { type: "abilityAttackMod", name: "Discipline", attributes: ["int"] },
    { type: "statblock", tag: "item", name: "Psychic Blade", source: "XPHB" },
    { type: "statblock", tag: "creature", name: "Vestige Companion", source: "AU" },
    { type: "quote", entries: ["Words."], by: "Speaker" },
    { type: "mystery", label: "Unread words" },
  ]);
  expect(sections).toEqual([
    { text: "Spell save DC = 8 + your proficiency bonus + your spellcasting ability modifier" },
    { text: "Discipline attack modifier = your proficiency bonus + your Intelligence modifier" },
    { text: "{@item Psychic Blade|XPHB}: Simple melee weapon, 1d6 Psychic damage, Finesse, Thrown (range 60/120), Mastery: Vex." },
    { text: "Stat block: {@creature Vestige Companion|AU}" },
    { text: "Words.\n\n— Speaker" },
    { text: "Unread words" },
  ]);
  expect(warnings).toContainEqual(expect.stringContaining('"mystery"'));
});

test("nested tags resolve and a subclass tag shows its name; choice and prerequisite text stay as the rules read them", () => {
  const { row, sections } = feat(
    ["{@note See {@spell Light|XPHB} and {@i the {@subclass Beast Master|Ranger|XPHB|XPHB}}.}",
      { type: "options", count: 2, entries: ["Gain {@spell Light|XPHB}."] }],
    { prerequisite: [{ feature: ["Fighting Style"] }] },
  );
  expect(sections[0].text).toBe("See {@spell Light|XPHB} and the Beast Master.");
  expect(row.content.choices).toMatchObject([{ kind: "manual", text: "Gain Light." }]);
  expect(row.content.prerequisites).toEqual([{ text: "Fighting Style Feature" }]);
});
