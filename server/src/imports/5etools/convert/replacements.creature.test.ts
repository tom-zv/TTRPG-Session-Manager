import { describe, expect, test } from "vitest";
import { transform5eToolsMonster } from "./monster-converter.js";
import { buildCreatureLookup, buildReplacementLookup, type Replacements } from "./replacements.js";
import { createSourceFilter } from "./source-filter.js";

// Targets written from the pinned records (commit 01b77a4f) before the converter followed them.
const reprint = (name: string, source: string, uid: string) => ({ name, source, reprintedAs: [uid] });
const kept = (name: string, source: string) => ({ name, source });
const items = [
  reprint("Wand of Wonder", "DMG", "Wand of Wonder|XDMG"), kept("Wand of Wonder", "XDMG"),
  reprint("Acid (vial)", "PHB", "Acid|XPHB"), kept("Acid", "XPHB"),
  { name: "Oathbow", source: "DMG", reprintedAs: [{ uid: "Oathbow|XDMG", tag: "item" }] }, kept("Oathbow", "XDMG"),
  reprint("Potion of Cold Resistance", "DMG", "Potion of Cold Resistance|XDMG"), kept("Potion of Cold Resistance", "XDMG"),
  reprint("Hand of Vecna", "DMG", "Hand of Vecna|XDMG"), kept("Hand of Vecna", "XDMG"),
  reprint("Holy Water (flask)", "PHB", "Holy Water|XPHB"), kept("Holy Water", "XPHB"),
  reprint("Wave", "DMG", "Wave|XDMG"), kept("Wave", "XDMG"),
  { name: "+1 Armor", inherits: { source: "DMG" } },
  kept("Heartstone", "MM"),
];
const spells = [
  reprint("Branding Smite", "PHB", "Shining Smite|XPHB"), kept("Shining Smite", "XPHB"),
  reprint("Feeblemind", "PHB", "Befuddlement|XPHB"), kept("Befuddlement", "XPHB"),
  reprint("Fireball", "PHB", "Fireball|XPHB"), kept("Fireball", "XPHB"),
  reprint("Thunderclap", "XGE", "Thunderclap|XPHB"), kept("Thunderclap", "XPHB"),
  reprint("Enervation", "XGE", "Enervation|AU"), kept("Enervation", "AU"),
];
const filter = createSourceFilter();
const replacements: Replacements = {
  item: buildReplacementLookup("item", items, filter),
  spell: buildReplacementLookup("spell", spells, filter),
};
const convert = (record: object, lookups: Replacements = replacements) =>
  transform5eToolsMonster({ name: "Test", source: "MPMM", ...record }, lookups).entity;
const entry = (text: string) => ({ name: "Entry", entries: [text] });

describe("creature references to left-out records", () => {
  test.each([
    ["Jim Darkmagic: same name", "{@item wand of wonder}", "{@item Wand of Wonder|XDMG|wand of wonder}"],
    ["Kobold Inventor: another name, its own words", "{@item acid (vial)|PHB|flask of acid}", "{@item Acid|XPHB|flask of acid}"],
    ["Uthgardt Barbarian Leader: a reprint tagged item", "{@item oathbow}", "{@item Oathbow|XDMG|oathbow}"],
    ["Nauk: words for a longer name", "{@item potion of cold resistance||potions of resistance (cold)}",
      "{@item Potion of Cold Resistance|XDMG|potions of resistance (cold)}"],
    ["Arkhan: same words need no display text", "{@item Hand of Vecna}", "{@item Hand of Vecna|XDMG}"],
    ["Ezmerelda: another name", "{@item holy water (flask)|phb|vials of holy water}", "{@item Holy Water|XPHB|vials of holy water}"],
    ["Gar Shatterkeel: the trident", "{@item Wave}", "{@item Wave|XDMG}"],
    ["a bare spell name no kept spell has", "{@spell branding smite}", "{@spell Shining Smite|XPHB|branding smite}"],
    ["a bare spell name a kept spell has", "{@spell fireball}", "{@spell fireball}"],
    ["lair text: the common word wave", "{@item wave}", "{@item wave|DMG}"],
    ["a generated variant", "{@item +1 studded leather armor}", "{@item +1 studded leather armor|DMG}"],
    ["no reprint", "{@item heartstone|MM}", "{@item heartstone|MM}"],
  ])("%s", (_case, raw, expected) => {
    expect(convert({ trait: [entry(raw)] }).traits?.[0]?.description).toBe(expected);
  });

  test("actions of every type, headers and spellcasting text move too", () => {
    const tag = "{@item wand of wonder}";
    const entity = convert({
      action: [entry(tag)], bonus: [entry(tag)], reaction: [entry(tag)], legendary: [entry(tag)],
      legendaryHeader: [tag], spellcasting: [{ name: "Spellcasting", headerEntries: [tag] }],
    });
    const texts = [
      ...entity.actions?.map(action => action.description) ?? [],
      ...entity.legendary_header ?? [],
      ...entity.spellcasting?.flatMap(block => block.descriptions) ?? [],
    ];
    expect(texts.join(" ")).not.toContain("|DMG");
    expect(texts).toHaveLength(6);
  });

  test("a spell list changes the book of a same name only, never the printed name", () => {
    const list = convert({ spellcasting: [{ name: "Spellcasting", will: [
      "{@spell thunderclap|XGE}", "{@spell enervation|XGE} (at 9th level)",
      // Arkhan the Cruel and Arcturia: the replacement has another name, which a list cannot show.
      "{@spell branding smite}", "{@spell feeblemind}", "{@spell feeblemind|PHB} (1/day)", "{@spell fireball}",
    ] }] }).spellcasting?.[0]?.frequency_groups?.[0]?.spells;
    expect(list).toEqual([
      { name: "thunderclap", source: "XPHB" },
      { name: "enervation", source: "AU", note: "at 9th level" },
      { name: "branding smite" },
      { name: "feeblemind" },
      { name: "feeblemind", source: "PHB", note: "1/day" },
      { name: "fireball" },
    ]);
  });

  test("without lookups, as for --file, every reference stays", () => {
    const entity = convert({ trait: [entry("{@item wand of wonder} and {@spell branding smite}")] }, {});
    expect(entity.traits?.[0]?.description).toBe("{@item wand of wonder|DMG} and {@spell branding smite}");
  });
});

describe("the creature a mention opens", () => {
  // From the pinned bestiary, except the cycle, the fork and the rename chain's middle.
  const creatures = [
    kept("Mammoth", "XMM"), reprint("Mammoth", "MM", "Mammoth|XMM"),
    reprint("Goblin", "MM", "Goblin Warrior|XMM"), kept("Goblin Warrior", "XMM"),
    kept("Bestial Spirit", "XPHB"), reprint("Bestial Spirit", "TCE", "Bestial Spirit|XPHB"),
    reprint("Drow", "MM", "Drow|XPHB"), kept("Drow", "ZZZ"),
    kept("Flumph", "MM"), kept("Mary Greymalkin", "LLK"),
    reprint("Old Imp", "VGM", "New Imp|MTF"), reprint("New Imp", "MTF", "Imp|XMM"), kept("Imp", "XMM"),
    reprint("Ouro", "MM", "Boros|DMG"), reprint("Boros", "DMG", "Ouro|MM"),
    { name: "Twin", source: "MM", reprintedAs: ["Imp|XMM", "Mammoth|XMM"] },
  ];
  const linked = (raw: string, using = filter) =>
    convert({ trait: [entry(raw)] }, { creature: buildCreatureLookup(creatures, using) }).traits?.[0]?.description;

  test.each([
    ["a named printing the import keeps", "{@creature bestial spirit|XPHB}", "{@creature Bestial Spirit|XPHB|bestial spirit}"],
    ["a named printing, by its reprint", "{@creature Bestial Spirit|TCE}", "{@creature Bestial Spirit|XPHB}"],
    ["a chain of reprints", "{@creature Old Imp|VGM}", "{@creature Imp|XMM|Old Imp}"],
    ["no book: the revised printing", "{@creature mammoth}", "{@creature Mammoth|XMM|mammoth}"],
    ["no book: the reprint under another name", "{@creature goblin||goblins}", "{@creature Goblin Warrior|XMM|goblins}"],
    ["another book, as named", "{@creature Mary Greymalkin|LLK}", "{@creature Mary Greymalkin|LLK}"],
  ])("is %s", (_case, raw, stored) => expect(linked(raw)).toBe(stored));

  test.each([
    ["only a namesake in another book", "{@creature drow}", "drow"],
    ["a left-out creature nothing replaces", "{@creature flumph||flumphs}", "flumphs"],
    ["an unknown creature", "{@creature Nobody|XMM}", "Nobody"],
    ["reprints in a circle", "{@creature Ouro}", "Ouro"],
    ["two replacements", "{@creature Twin}", "Twin"],
  ])("is none for %s", (_case, raw, stored) => expect(linked(raw)).toBe(stored));

  test("follows the selection of a whole import", () => {
    const everything = createSourceFilter({ exclude: [], includeReprinted: true });
    expect(linked("{@creature goblin}, {@creature mammoth}, {@creature mammoth|MM}", everything))
      .toBe("{@creature Goblin|MM|goblin}, {@creature Mammoth|XMM|mammoth}, {@creature Mammoth|MM|mammoth}");
    expect(linked("{@creature mammoth}", createSourceFilter({ only: ["VGM"] }))).toBe("{@creature Mammoth|XMM|mammoth}");
  });
});
