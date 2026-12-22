import { describe, expect, test } from "vitest";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { itemSources } from "../../../../tests/fixtures/5eToolsItems.js";
import { buildItemImportPlan } from "./item-converter.js";
import { buildReplacementLookup, replaceReferenceTags } from "./replacements.js";
import { createSourceFilter } from "./source-filter.js";
import { transform5eToolsSpell } from "./spell-converter.js";

// `reprintedAs` as the pinned files write it (commit 01b77a4f). Upstream has no chain of two and no
// two kept ends, so the Old, Twin and Loop records are made up.
const to = (...uids: Array<string | { uid: string; tag: string }>) => ({ reprintedAs: uids });
const tagged = (uid: string, tag = "item") => ({ uid, tag });
const items = [
  { name: "Holy Water (flask)", source: "PHB", ...to("Holy Water|XPHB") },
  { name: "Holy Water", source: "XPHB" },
  { name: "Dagger", source: "PHB", ...to("Dagger|XPHB") },
  { name: "Dagger", source: "XPHB" },
  { name: "Thieves' Tools", source: "PHB", ...to("Thieves' Tools|XPHB") },
  { name: "Thieves' Tools", source: "XPHB" },
  { name: "Wand of Wonder", source: "DMG", ...to("Wand of Wonder|XDMG") },
  { name: "Wand of Wonder", source: "XDMG" },
  { name: "Deck of Many Things", source: "DMG", ...to("Deck of Many Things|XDMG") },
  { name: "Deck of Many Things", source: "XDMG" },
  { name: "Hammer", source: "PHB" },
  { name: "Hammer", source: "XPHB" },
  { name: "Sword of Sharpness", source: "DMG" },
  { name: "+2 Weapon", inherits: { source: "DMG" } },
  { name: "Old Thing", source: "PHB", ...to("Older Thing|DMG") },
  { name: "Older Thing", source: "DMG", ...to("New Thing|XDMG") },
  { name: "New Thing", source: "XDMG" },
  { name: "Twin", source: "PHB", ...to("Left|XPHB", "Right|XPHB") },
  { name: "Left", source: "XPHB" },
  { name: "Right", source: "XPHB" },
  { name: "Net", source: "PHB", ...to(tagged("Net|XPHB")) },
  { name: "Net", source: "XPHB" },
  { name: "Oathbow", source: "DMG", ...to(tagged("Oathbow|XDMG")) },
  { name: "Oathbow", source: "XDMG" },
  { name: "Mixed Twin", source: "PHB", ...to("Left|XPHB", tagged("Right|XPHB")) },
  { name: "Turned Spell", source: "PHB", ...to(tagged("Left|XPHB", "spell")) },
  { name: "Loop", source: "PHB", ...to("Pool|DMG") },
  { name: "Pool", source: "DMG", ...to("Loop|PHB") },
];
const spells = [
  { name: "Branding Smite", source: "PHB", ...to("Shining Smite|XPHB") },
  { name: "Shining Smite", source: "XPHB" },
  { name: "Summon Construct", source: "TCE", ...to("Summon Construct|XPHB") },
  { name: "Summon Construct", source: "XPHB" },
  { name: "Fireball", source: "PHB", ...to("Fireball|XPHB") },
  { name: "Fireball", source: "XPHB" },
];

const filter = createSourceFilter();
const replacements = { item: buildReplacementLookup("item", items, filter), spell: buildReplacementLookup("spell", spells, filter) };
const moved = (text: string) => replaceReferenceTags(text, replacements);

describe("replacement lookup", () => {
  test.each([
    ["same name in another book", "{@item thieves' tools|PHB}", "{@item Thieves' Tools|XPHB|thieves' tools}"],
    ["the same words need no display text", "{@item Wand of Wonder|DMG}", "{@item Wand of Wonder|XDMG}"],
    ["another name", "{@item Holy Water (flask)|phb}", "{@item Holy Water|XPHB|Holy Water (flask)}"],
    ["its own display text", "{@item Holy Water (flask)|phb|holy water}", "{@item Holy Water|XPHB|holy water}"],
    ["a plural", "{@item dagger|phb|daggers}", "{@item Dagger|XPHB|daggers}"],
    ["a spell by another name", "{@spell branding smite|PHB}", "{@spell Shining Smite|XPHB|branding smite}"],
    ["a footnote in a table", "| {@item Deck of Many Things|DMG}* |", "| {@item Deck of Many Things|XDMG}* |"],
    ["a reprint tagged with its own kind", "{@item net|phb}", "{@item Net|XPHB|net}"],
    ["a tagged reprint in the 2024 DMG", "{@item oathbow|DMG}", "{@item Oathbow|XDMG|oathbow}"],
    ["a chain of two", "{@item old thing|PHB}", "{@item New Thing|XDMG|old thing}"],
  ])("moves %s", (_case, text, expected) => {
    expect(moved(text)).toBe(expected);
    expect(stripInlineTags(moved(text))).toBe(stripInlineTags(text));
  });

  test.each([
    ["a namesake alone", "{@item hammer|phb}"],
    ["no reprint", "{@item sword of sharpness|DMG}"],
    ["a magic variant with no reprint", "{@item +2 weapon|DMG}"],
    ["two kept ends", "{@item twin|PHB}"],
    ["two kept ends, one of them tagged", "{@item mixed twin|PHB}"],
    ["a reprint of another kind with an item's name", "{@item turned spell|PHB}"],
    ["a cycle", "{@item loop|PHB}"],
    ["an unknown name", "{@item nothing|PHB}"],
    ["a kept record", "{@item dagger|XPHB}"],
    ["a bare spell name", "{@spell fireball}"],
    ["other tags", "{@condition prone} and {@creature goblin|MM}"],
  ])("leaves %s as written", (_case, text) => {
    expect(moved(text)).toBe(text);
  });

  test("a record the run keeps is not moved", () => {
    const all = buildReplacementLookup("item", items, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(all("dagger", "phb")).toBeUndefined();
  });
});

describe("converted records", () => {
  const tools = (name: string, source: string) => ({ name, source, rarity: "none" });
  const lyre = {
    name: "Lyre of Building", source: "TCE", rarity: "rare",
    entries: ["You can cast {@spell summon construct|TCE} with {@item thieves' tools|PHB}."],
    attachedSpells: { daily: { 1: ["summon construct|tce"] }, other: ["branding smite|phb"] },
  };
  const renamed = { name: "Smiter", source: "HB", rarity: "rare", attachedSpells: { daily: { 1: ["branding smite|phb"] } } };
  const sources = itemSources({
    items: [{ ...tools("Thieves' Tools", "PHB"), ...to("Thieves' Tools|XPHB") }, tools("Thieves' Tools", "XPHB"), lyre, renamed],
    bases: [], variants: [], groups: [],
  });
  const details = (name: string, options: Parameters<typeof buildItemImportPlan>[1]) =>
    buildItemImportPlan(sources, options).records.find(record => record.name === name)?.details;

  test("an item's text, spell list and spell effects move", () => {
    expect(details("Lyre of Building", { filter, spells })).toMatchObject({
      description: "You can cast {@spell Summon Construct|XPHB|summon construct} with {@item Thieves' Tools|XPHB|thieves' tools}.",
      spells: [{ name: "summon construct", source: "XPHB" }, { name: "Shining Smite", source: "XPHB" }],
      effects: [{ kind: "spell", name: "summon construct", source: "XPHB" }],
    });
  });

  test("a renamed spell keeps its effect, whose use counter is keyed by the name", () => {
    expect(details("Smiter", { filter, spells })).toMatchObject({
      spells: [{ name: "Shining Smite", source: "XPHB" }],
      effects: [{ kind: "spell", name: "branding smite", source: "PHB" }],
    });
  });

  test("without the spell files, spell references stay and item references still move", () => {
    expect(details("Lyre of Building", { filter })).toMatchObject({
      description: "You can cast {@spell summon construct|TCE} with {@item Thieves' Tools|XPHB|thieves' tools}.",
      spells: [{ name: "summon construct", source: "TCE" }, { name: "branding smite", source: "PHB" }],
    });
  });

  test("a spell's description and higher levels move", () => {
    const { spell } = transform5eToolsSpell({
      name: "Ceremony", source: "XGE", level: 1, school: "A",
      entries: ["Use {@item Holy Water (flask)|phb|holy water}."],
      entriesHigherLevel: [{ type: "entries", name: "At Higher Levels", entries: ["More {@item dagger|phb|daggers}."] }],
    }, undefined, replacements);
    expect(spell.description).toBe("Use {@item Holy Water|XPHB|holy water}.");
    expect(spell.higher_levels).toBe("More {@item Dagger|XPHB|daggers}.");
  });
});
