import { describe, expect, test } from "vitest";
import type { PcCatalogImportPlan } from "./pc-catalog-converter.js";
import { buildReplacementLookup, replaceOptionReferences, type Replacements } from "./replacements.js";
import { createSourceFilter } from "./source-filter.js";

// Targets written from the pinned records (commit 01b77a4f) before the import followed them.
const reprint = (name: string, source: string, uid: string) => ({ name, source, reprintedAs: [uid] });
const kept = (name: string, source: string) => ({ name, source });
const items = [
  reprint("Ink (1-ounce bottle)", "PHB", "Ink|XPHB"), kept("Ink", "XPHB"),
  reprint("Ink Pen", "PHB", "Ink Pen|XPHB"), kept("Ink Pen", "XPHB"),
  reprint("Traveler's Clothes", "PHB", "Traveler's Clothes|XPHB"), kept("Traveler's Clothes", "XPHB"),
  reprint("Trinket", "PHB", "Trinket|XPHB"), kept("Trinket", "XPHB"),
  reprint("Pouch", "PHB", "Pouch|XPHB"), kept("Pouch", "XPHB"),
  reprint("Oil (flask)", "PHB", "Oil|XPHB"), kept("Oil", "XPHB"),
  reprint("Acid (vial)", "PHB", "Acid|XPHB"), kept("Acid", "XPHB"),
  reprint("Herbalism Kit", "PHB", "Herbalism Kit|XPHB"), kept("Herbalism Kit", "XPHB"),
  reprint("Thieves' Tools", "PHB", "Thieves' Tools|XPHB"), kept("Thieves' Tools", "XPHB"),
  kept("Common Clothes", "PHB"),
];
const spells = [
  reprint("Branding Smite", "PHB", "Shining Smite|XPHB"), kept("Shining Smite", "XPHB"),
  reprint("Summon Construct", "TCE", "Summon Construct|XPHB"), kept("Summon Construct", "XPHB"),
  reprint("Friends", "PHB", "Friends|XPHB"), kept("Friends", "XPHB"),
];
const filter = createSourceFilter();
const replacements: Replacements = {
  item: buildReplacementLookup("item", items, filter),
  spell: buildReplacementLookup("spell", spells, filter),
};

const row = (text: string, prerequisite?: string): PcCatalogImportPlan["rows"][number] => ({
  key: "background:test|test", kind: "background", name: "Test", source: "TEST", families: [],
  content: {
    sections: [{ title: "Equipment", text, requires: [0] }],
    ...(prerequisite ? { prerequisites: [{ text: prerequisite }] } : {}),
    metadata: { equipmentSuggestions: [{ name: "ink pen", source: "PHB" }] },
    choices: [],
  },
  references: [{ relation: "mention", target: { kind: "feat", key: "feat:x|test" } }],
  upstream: { entries: [text] } as PcCatalogImportPlan["rows"][number]["upstream"],
});
const plan = (...rows: PcCatalogImportPlan["rows"]) =>
  ({ rows, counts: {}, invalid: [], excluded: [], unresolved: [], cyclic: [], unsupported: [] }) as unknown as PcCatalogImportPlan;
const moved = (text: string, lookups = replacements) =>
  replaceOptionReferences(plan(row(text)), lookups).rows[0]!.content.sections[0]!.text;

describe("option text references to left-out records", () => {
  test.each([
    ["Anthropologist: another name, with its own words", "{@item Ink (1-ounce bottle)|phb|bottle of ink}", "{@item Ink|XPHB|bottle of ink}"],
    ["Anthropologist: same name, printed in lower case", "an {@item ink pen|phb}", "an {@item Ink Pen|XPHB|ink pen}"],
    ["Anthropologist: a longer list", "{@item traveler's clothes|phb}, one {@item trinket|phb}, and a {@item pouch|phb}",
      "{@item Traveler's Clothes|XPHB|traveler's clothes}, one {@item Trinket|XPHB|trinket}, and a {@item Pouch|XPHB|pouch}"],
    ["Astral Drifter: written with the book in capitals", "{@item Ink (1-ounce bottle)|PHB|bottle of ink}", "{@item Ink|XPHB|bottle of ink}"],
    ["Simic Scientist: words kept", "a {@item oil (flask)|phb|flask of oil} and a {@item acid (vial)|phb|vial of acid}",
      "a {@item Oil|XPHB|flask of oil} and a {@item Acid|XPHB|vial of acid}"],
    ["Boros Legionnaire: no reprint", "{@item common clothes|phb}", "{@item common clothes|phb}"],
    ["Zariel: a spell without a source", "{@spell branding smite}", "{@spell Shining Smite|XPHB|branding smite}"],
    ["Azorius Functionary: a bare name a kept spell has", "{@spell friends}", "{@spell friends}"],
    ["Battle Smith Spells: a table", "| 3rd | {@spell heroism}, {@spell branding smite} |",
      "| 3rd | {@spell heroism}, {@spell Shining Smite|XPHB|branding smite} |"],
    ["Clockwork Magic: a table", "| 9th | {@spell summon construct|TCE} |", "| 9th | {@spell Summon Construct|XPHB|summon construct} |"],
    ["Implements of Mercy: a training grant, in a nested list", "- Proficiency:\n  - {@item herbalism kit|PHB}",
      "- Proficiency:\n  - {@item Herbalism Kit|XPHB|herbalism kit}"],
    ["Soulknife: tools named in text", "your {@item thieves' tools|PHB}", "your {@item Thieves' Tools|XPHB|thieves' tools}"],
    ["Tokens of the Departed: display words", "{@item Trinket|phb|Trinkets}", "{@item Trinket|XPHB|Trinkets}"],
    ["a tag already kept", "{@item Herbalism Kit|XPHB}", "{@item Herbalism Kit|XPHB}"],
  ])("%s", (_case, raw, expected) => {
    expect(moved(raw)).toBe(expected);
  });

  test("prerequisite text moves too, and nothing else of the option changes", () => {
    const original = row("{@item pouch|phb}", "{@spell branding smite}");
    const before = structuredClone(original);
    const [after] = replaceOptionReferences(plan(original), replacements).rows;
    expect(after!.content.sections).toEqual([{ title: "Equipment", text: "{@item Pouch|XPHB|pouch}", requires: [0] }]);
    expect(after!.content.prerequisites).toEqual([{ text: "{@spell Shining Smite|XPHB|branding smite}" }]);
    expect({ ...after, content: { ...after!.content, sections: before.content.sections, prerequisites: before.content.prerequisites } })
      .toEqual(before);
    expect(original).toEqual(before);
  });

  test("an option without prerequisites gets none, and one without lookups keeps its text", () => {
    const [after] = replaceOptionReferences(plan(row("{@item pouch|phb}")), {}).rows;
    expect(after!.content.sections[0]!.text).toBe("{@item pouch|phb}");
    expect("prerequisites" in after!.content).toBe(false);
  });

  test("every source included leaves every reference", () => {
    const all = createSourceFilter({ exclude: [], includeReprinted: true });
    expect(moved("{@item ink pen|phb} {@spell branding smite}", {
      item: buildReplacementLookup("item", items, all), spell: buildReplacementLookup("spell", spells, all),
    })).toBe("{@item ink pen|phb} {@spell branding smite}");
  });
});
