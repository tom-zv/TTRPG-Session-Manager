import { describe, expect, test } from "vitest";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { buildPcCatalogImportPlan, readPcOptionPrintings, type PcCatalogInputs } from "./pc-catalog-converter.js";
import { buildOptionLookup } from "./replacements.js";
import { createSourceFilter } from "./source-filter.js";
import { transform5eToolsSpell } from "./spell-converter.js";
import type { TextLinks } from "./text-renderer.js";

// Shaped like the pinned records: a 2014 book the default selection leaves out, and its 2024 reprints.
const druid = (source: string) => ({ name: "Druid", source, hd: { number: 1, faces: 8 } });
const cleric = (source: string, classFeatures: string[] = []) => ({ name: "Cleric", source, hd: { number: 1, faces: 8 }, classFeatures });
const domain = (name: string, source: string, classSource: string, rest: object = {}) =>
  ({ name: `${name} Domain`, shortName: name, source, className: "Cleric", classSource, ...rest });
const feature = (name: string, className: string, level: number) =>
  ({ name, className, classSource: "XPHB", source: "XPHB", level, entries: [`${name} rules.`] });
const feat = (name: string, source: string, rest: object = {}) => ({ name, source, entries: [`${name} rules.`], ...rest });

const inputs = (feats: object[] = []): PcCatalogInputs => ({
  classFiles: [{ file: "class/class-test.json", data: {
    class: [
      cleric("PHB"), cleric("XPHB", ["Channel Divinity|Cleric|XPHB|2"]), druid("XPHB"),
      { name: "Paladin", source: "XPHB", hd: { number: 1, faces: 10 }, classFeatures: ["Channel Divinity|Paladin|XPHB|3", "Smite|Paladin|XPHB|2"] },
    ],
    subclass: [
      domain("War", "PHB", "PHB", { reprintedAs: ["War|Cleric|XPHB|XPHB"] }), domain("War", "PHB", "XPHB"), domain("War", "XPHB", "XPHB"),
      domain("Nature", "PHB", "PHB"), domain("Nature", "PHB", "XPHB"),
      domain("Grave", "XGE", "PHB"), domain("Grave", "XGE", "XPHB"),
      // Its reprint shares kind, name and book with the one of another class.
      domain("Ancestor", "XGE", "PHB", { reprintedAs: ["Spirit|Cleric|XPHB|TCE"] }), domain("Ancestor", "XGE", "XPHB"),
      domain("Spirit", "TCE", "XPHB"), { ...domain("Spirit", "TCE", "XPHB"), className: "Druid" },
    ],
    classFeature: [feature("Channel Divinity", "Cleric", 2), feature("Channel Divinity", "Paladin", 3), feature("Smite", "Paladin", 2)],
  } }],
  races: {
    race: [{ name: "Dwarf", source: "PHB" }, { name: "Dwarf", source: "XPHB" }, { name: "Elf", source: "PHB" }, { name: "Grung", source: "OGA" }],
    subrace: [{ name: "Hill", source: "PHB", raceName: "Dwarf", raceSource: "PHB" }, { name: "High", source: "PHB", raceName: "Elf", raceSource: "PHB" }],
  },
  backgrounds: { background: [{ name: "Sage", source: "PHB", reprintedAs: ["Sage|XPHB"] }, { name: "Sage", source: "XPHB" }, { name: "Outlander", source: "PHB" }] },
  feats: { feat: [
    feat("Healer", "PHB", { reprintedAs: ["Healer|XPHB"] }), feat("Healer", "XPHB"),
    feat("Old Gift", "PHB", { reprintedAs: ["New Gift|TCE"] }), feat("New Gift", "TCE"), feat("Old Gift", "ZZZ"), ...feats,
  ] },
  optionalFeatures: { optionalfeature: [] },
});
const everything = createSourceFilter({ exclude: [], includeReprinted: true });
const lookup = (filter = createSourceFilter()) => buildOptionLookup(readPcOptionPrintings(inputs(), filter));

/** What the body of a spell says after the import. */
const linked = (text: string, links: TextLinks = { option: lookup() }) => transform5eToolsSpell({
  name: "Test", source: "XPHB", level: 1, school: "A", time: [{ number: 1, unit: "action" }],
  range: { type: "point", distance: { type: "self" } }, components: { v: true }, duration: [{ type: "instant" }], entries: [text],
} as never, undefined, links).spell.description;

describe("the option a mention opens", () => {
  test.each([
    ["the named printing", "{@feat Healer|XPHB}", "{@option Healer|XPHB|feat}"],
    ["the reprint of a named book", "{@feat healer|PHB}", "{@option Healer|XPHB|feat|healer}"],
    ["the revised printing without a book", "{@background sage}", "{@option Sage|XPHB|background|sage}"],
    ["the 2014 one's reprint, not a namesake in another book", "{@feat Old Gift}", "{@option New Gift|TCE|feat|Old Gift}"],
    ["a class, with the printed plural", "{@class cleric||Clerics}", "{@option Cleric|XPHB|class|Clerics}"],
    ["a class feature", "{@classFeature Smite|Paladin|XPHB|2|XPHB|Paladin's Smite}", "{@option Smite|XPHB|classFeature|Paladin's Smite}"],
    ["a species", "{@race grung|OGA}", "{@option Grung|OGA|species|grung}"],
    ["the subclass a class mention goes on to", "{@class Cleric|XPHB|War Domain|War|XPHB}", "{@option War Domain|XPHB|subclass}"],
    ["that subclass's reprint", "{@class Cleric|PHB|the war god's|War|PHB}", "{@option War Domain|XPHB|subclass|the war god's}"],
    ["its reprint, when the mention pairs it with the 2024 class", "{@class Cleric|XPHB|War|War}", "{@option War Domain|XPHB|subclass|War}"],
    ["a subclass stored for the 2024 class", "{@subclass Grave|Cleric|PHB|XGE}", "{@option Grave Domain|XGE|subclass|Grave}"],
    ["the subclass itself, when its reprint cannot be told apart", "{@class Cleric|PHB|Ancestor|Ancestor|XGE}", "{@option Ancestor Domain|XGE|subclass|Ancestor}"],
  ])("is %s", (_case, raw, stored) => expect(linked(raw)).toBe(stored));

  test.each([
    ["one that shares kind, name and book with another", "{@classFeature Channel Divinity|Cleric|XPHB|2|XPHB}", "Channel Divinity"],
    ["a left-out one nothing replaces", "{@background outlander||Outlanders}", "Outlanders"],
    ["a left-out subclass, never its class", "{@class Cleric|PHB|Nature domain|Nature|PHB}", "Nature domain"],
    ["a lineage the import leaves out", "{@race dwarf (hill)||Dwarf, hill}", "Dwarf, hill"],
    ["an unknown name", "{@feat Nothing|XPHB}", "Nothing"],
  ])("is none for %s", (_case, raw, words) => expect(linked(raw)).toBe(words));

  test("with every printing kept, a bare name still means the revised one and a lineage opens by its species", () => {
    const links = { option: lookup(everything) };
    expect(linked("{@feat Healer}, {@feat Healer|PHB}", links)).toBe("{@option Healer|XPHB|feat}, {@option Healer|PHB|feat}");
    expect(linked("{@race dwarf (hill)||Dwarf, hill} or {@race dwarf (high)}", links)).toBe("{@option Hill|PHB|lineage|Dwarf, hill} or dwarf (high)");
    // Both lists of the 2014 subclass are kept then, under one name and book.
    expect(linked("{@class Cleric|PHB|War|War|PHB}", links)).toBe("War");
  });

  test("a run over one book links what a whole import keeps", () => {
    expect(linked("{@feat Healer|PHB}", { option: lookup(createSourceFilter({ only: ["XGE"] })) })).toBe("{@option Healer|XPHB|feat}");
  });
});

describe("option text", () => {
  const links: TextLinks = {
    option: lookup(), creature: body => ({ name: body.split("|")[0]!, source: "XMM" }),
    rule: (tag, body) => tag === "action" ? { kind: "action", name: body, source: "XPHB" } : undefined,
  };
  const plan = (entries: unknown[], using?: TextLinks) => buildPcCatalogImportPlan(inputs([feat("Mentor", "XPHB", { entries })]), createSourceFilter(), using)
    .rows.find(row => row.key === "feat:mentor|xphb")!;

  test("links options and creatures beside rules, in tables and inside other tags, and not the option itself", () => {
    const entries = [
      "Take {@feat Healer||healers}, {@action Dodge} or a {@creature Wolf}; {@i a {@background sage}} knows {@feat Mentor|XPHB}.",
      { type: "table", colLabels: ["d4", "Gift"], rows: [["1", "{@feat Old Gift}"]] },
    ];
    const row = plan(entries, links);
    expect(row.content.sections.map(section => section.text)).toEqual([
      "Take {@option Healer|XPHB|feat|healers}, {@rule Dodge|XPHB|action} or a {@creature Wolf|XMM}; a {@option Sage|XPHB|background|sage} knows Mentor.",
      "| d4 | Gift |\n| 1 | {@option New Gift|TCE|feat|Old Gift} |",
    ]);
    // Its references, guards and everything beside the texts are those of a run without links.
    const words = plan(entries);
    const inWords = { ...row, content: { ...row.content, sections: row.content.sections.map(section => ({ ...section, text: stripInlineTags(section.text) })) } };
    expect(inWords).toEqual(words);
    expect(row.content.sections[0]!.requires).toHaveLength(2);
  });
});
