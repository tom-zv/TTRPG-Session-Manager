import { expect, test } from "vitest";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { itemSources } from "../../../../tests/fixtures/5eToolsItems.js";
import { buildItemImportPlan } from "./item-converter.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { transform5eToolsMonster } from "./monster-converter.js";
import { createSourceFilter } from "./source-filter.js";
import { transform5eToolsSpell } from "./spell-converter.js";
import type { RuleLookup, TextLinks } from "./text-renderer.js";

// Which texts of a record carry rule links. What a mention opens is rules-converter.test.ts.
const rule: RuleLookup = (tag, body) => {
  const name = body.split("|")[0]!;
  return tag === "action" ? { kind: "action", name, source: "XPHB" } : tag === "condition" ? { kind: "condition", name, source: "XPHB" } : undefined;
};

test("a spell links its rules text and not its trigger or lead-ins", () => {
  const { spell } = transform5eToolsSpell({
    name: "Test Ward", source: "XPHB", level: 1, school: "A", time: [{ number: 1, unit: "reaction", condition: "when you {@action Dodge}" }],
    range: { type: "point", distance: { type: "self" } }, components: { v: true }, duration: [{ type: "instant" }],
    entries: ["You {@action Dodge}.", { type: "entries", name: "{@action Help}", entries: ["It is {@condition Prone}."] }],
    entriesHigherLevel: [{ type: "entries", name: "Using a Higher-Level Slot", entries: ["Also {@action Hide}."] }],
  } as never, undefined, { rule });
  expect(spell.description).toBe("You {@rule Dodge|XPHB|action}.\n\n**Help.** It is {@condition prone|XPHB|Prone}.");
  expect(spell.higher_levels).toContain("Also {@rule Hide|XPHB|action}.");
  expect(JSON.stringify({ ...spell, description: "", higher_levels: "" })).not.toContain("{@");
});

test("a creature links its entries and spellcasting text, and still reads the numbers in them", () => {
  const { entity } = transform5eToolsMonster({
    name: "Test Beast", source: "TEST", cr: "1",
    trait: [{ name: "{@action Dodge} Master", entries: ["It can {@action Dodge}."] }],
    action: [{ name: "Slam", entries: ["{@atkr m} {@hit 5}, reach 5 ft. {@h}5 damage and {@condition Prone}."] }],
    legendaryHeader: ["It can {@action Hide}."], legendary: [{ name: "Move", entries: ["It moves."] }],
    spellcasting: [{ name: "Spellcasting", headerEntries: ["It takes the {@action Magic} action (spell save {@dc 14}):"], will: ["{@spell light}"] }],
  } as never, { rule });
  expect(entity.traits?.[0]).toMatchObject({ name: "Dodge Master", description: "It can {@rule Dodge|XPHB|action}." });
  expect(entity.actions?.[0]?.description).toMatch(/Hit: 5 damage and \{@condition prone\|XPHB\|Prone\}\.$/);
  expect(entity.legendary_header).toEqual(["It can {@rule Hide|XPHB|action}."]);
  expect(entity.spellcasting?.[0]).toMatchObject({ save_dc: 14, descriptions: ["It takes the {@rule Magic|XPHB|action} action:"] });
});

test("an item links its description, reads its facts from the words, and a run without the rules writes words", () => {
  const items = [{ name: "Test Cloak", source: "XDMG", rarity: "rare", wondrous: true, entries: ["You can {@action Dodge}."] }];
  const described = (rules?: RuleLookup) => {
    const plan = buildItemImportPlan(itemSources({ items } as never), { filter: createSourceFilter(), links: { rule: rules } });
    expect(plan.failures).toEqual([]);
    return plan.records.find(record => record.name === "Test Cloak")?.details.description;
  };
  expect(described(rule)).toBe("You can {@rule Dodge|XPHB|action}.");
  expect(described()).toBe("You can Dodge.");
});

test("an option links its sections, and its keys, guards, choices and metadata do not change", () => {
  const plan = (links?: TextLinks) => buildPcCatalogImportPlan({
    classFiles: [], races: { race: [], subrace: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    feats: { feat: [
      { name: "Rogue Step", source: "XPHB", prerequisite: [{ level: 4 }], entries: [
        "Take the {@action Dodge} action.", { type: "entries", name: "{@condition Prone} Foes", entries: ["Beside {@feat Stout|XPHB} you {@action Hide}."] },
        { type: "table", colLabels: ["d4", "Act"], rows: [["1", "{@action Dash}"]] },
      ] },
      { name: "Stout", source: "XPHB", entries: ["Sturdy."] },
    ] },
  } as never, createSourceFilter(), links).rows;
  const [linked, words] = [plan({ rule }), plan()];
  const texts = (rows: typeof linked) => rows.find(row => row.name === "Rogue Step")!.content.sections.map(section => section.text);
  expect(texts(linked).join("\n")).toContain("Take the {@rule Dodge|XPHB|action} action.");
  expect(texts(linked).join("\n")).toContain("| 1 | {@rule Dash|XPHB|action} |");
  expect(texts(linked).join("\n")).toContain("you {@rule Hide|XPHB|action}.");
  expect(texts(linked).map(stripInlineTags)).toEqual(texts(words).map(stripInlineTags));
  const rest = (rows: typeof linked) => rows.map(({ content: { sections, ...content }, ...row }) =>
    ({ ...row, content, sections: sections.map(({ text: _text, ...section }) => section) }));
  expect(rest(linked)).toEqual(rest(words));
});

// Creature mentions stand in the same texts. Which creature they open is replacements.creature.test.ts.
const links: TextLinks = { rule, creature: body => ({ name: body.split("|")[0]!, source: "XMM" }) };

test("a spell links the creatures of its text, tables and lists, and not those of its trigger or lead-ins", () => {
  const { spell } = transform5eToolsSpell({
    name: "Test Call", source: "XPHB", level: 1, school: "C", time: [{ number: 1, unit: "reaction", condition: "when a {@creature Wolf} bites" }],
    range: { type: "point", distance: { type: "self" } }, components: { v: true }, duration: [{ type: "instant" }],
    entries: [
      "Two {@creature Wolf||wolves} can {@action Dodge}.", { type: "entries", name: "{@creature Wolf}", entries: ["It bites."] },
      { type: "table", colLabels: ["d4", "Beast"], rows: [["1", "{@creature Boar}"]] }, { type: "list", items: ["{@note a {@creature Rat}}"] },
    ],
  } as never, undefined, links);
  expect(spell.description).toBe("Two {@creature Wolf|XMM|wolves} can {@rule Dodge|XPHB|action}.\n\n**Wolf.** It bites."
    + "\n\n| d4 | Beast |\n| 1 | {@creature Boar|XMM} |\n\n- a {@creature Rat|XMM}");
  expect(spell.casting_trigger).toBe("when a Wolf bites");
});

test("a creature links the creatures of its entries, legendary header and spellcasting text, not of its names, notes or languages", () => {
  const { entity } = transform5eToolsMonster({
    name: "Test Pack Lord", source: "TEST", cr: "1", languages: ["the languages a {@creature Wolf} knew"],
    trait: [{ name: "{@creature Wolf} Friend", entries: ["It calls a {@creature Wolf}."] }],
    action: [{ name: "Slam", entries: ["{@atkr m} {@hit 5}, reach 5 ft. {@h}5 damage and a {@creature Wolf} appears."] }],
    legendaryHeader: ["Its {@creature Wolf||wolves} act too."], legendary: [{ name: "Move", entries: ["It moves."] }],
    spellcasting: [{ name: "Spellcasting", headerEntries: ["As a {@creature Wolf}, it casts (spell save {@dc 14}, {@hit 6} to hit with spell attacks):"],
      will: ["{@spell shapechange} (into a {@creature Wolf})"] }],
  } as never, links);
  expect(entity.traits?.[0]).toMatchObject({ name: "Wolf Friend", description: "It calls a {@creature Wolf|XMM}." });
  expect(entity.actions?.[0]?.description).toMatch(/and a \{@creature Wolf\|XMM\} appears\.$/);
  expect(entity.legendary_header).toEqual(["Its {@creature Wolf|XMM|wolves} act too."]);
  expect(entity.languages).toEqual(["the languages a Wolf knew"]);
  expect(entity.spellcasting?.[0]).toMatchObject({ save_dc: 14, spell_attack_bonus: 6, descriptions: ["As a {@creature Wolf|XMM}, it casts:"] });
  expect(entity.spellcasting?.[0]?.frequency_groups?.[0]?.spells).toEqual([{ name: "shapechange", note: "into a Wolf" }]);
});

test("an item links the creatures of its description", () => {
  const items = [{ name: "Test Horn", source: "XDMG", rarity: "rare", wondrous: true, entries: ["It summons a {@creature Wolf}."] }];
  const plan = buildItemImportPlan(itemSources({ items } as never), { filter: createSourceFilter(), links });
  expect([...plan.failures, ...plan.unsupported]).toEqual([]);
  expect(plan.records.find(record => record.name === "Test Horn")?.details.description).toBe("It summons a {@creature Wolf|XMM}.");
});
