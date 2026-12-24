import { describe, expect, test } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { WIDE_CARD_MIN_SECTION_CHARS, buildEntityInfoLines, buildEntitySections, entryParts, fillsWideCard, formatPrintedSpeedLine } from "./DnD5eEntityCard.utils.js";

const entity = (patch: Partial<DnD5eEntityDetails> = {}): DnD5eEntityDetails => ({
  templateId: 1,
  name: "Test",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "creature",
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  ...patch,
});

const text = (length: number) => "x".repeat(length);

describe("fillsWideCard", () => {
  test("a creature with a short action keeps the single-column card", () => {
    expect(fillsWideCard(entity({ actions: [{ name: "Bite", description: "Melee attack.", actionType: "action" }] }))).toBe(false);
  });

  test("traits and actions together count towards the threshold, wherever they sit", () => {
    const half = WIDE_CARD_MIN_SECTION_CHARS / 2;
    const onlyTrait = entity({ traits: [{ name: "", description: text(half) }] });
    expect(fillsWideCard(onlyTrait)).toBe(false);

    const traitAndReaction = entity({
      traits: [{ name: "", description: text(half) }],
      actions: [{ name: "", description: text(half), actionType: "reaction" }],
    });
    expect(fillsWideCard(traitAndReaction)).toBe(true);
  });

  test("a spellcaster's descriptions and spell lists count as text", () => {
    const spells = Array.from({ length: 30 }, (_, index) => ({ name: `Spell number ${index}` }));
    const caster = entity({
      spellcasting: [{ name: "Spellcasting", descriptions: [text(200)], levels: [{ level: 1, spells }] }],
    });
    expect(fillsWideCard(caster)).toBe(true);
    expect(fillsWideCard(entity({ spellcasting: [{ name: "Spellcasting", descriptions: [text(200)] }] }))).toBe(false);
  });

  test("a linked rule counts as the words it prints, so an import that adds links keeps the card's shape", () => {
    const linked = "{@rule Dodge|XPHB|action|Dodge}{@condition prone|XPHB|Prone}";
    const printed = "DodgeProne";
    const filled = (missing: number) => entity({
      actions: [{ name: "", description: linked + text(100), actionType: "action" }],
      spellcasting: [{ name: "", descriptions: [linked + text(WIDE_CARD_MIN_SECTION_CHARS - 100 - 2 * printed.length - missing)] }],
    });
    expect(fillsWideCard(filled(1))).toBe(false);
    expect(fillsWideCard(filled(0))).toBe(true);
  });
});

test("a creature an import linked counts as its words, and one somebody wrote as today", () => {
  const linked = "{@creature Goblin Warrior|XMM|goblin}";
  const filled = (origin: DnD5eEntityDetails["origin"], length: number) =>
    fillsWideCard(entity({ origin, actions: [{ name: "", description: linked + text(length), actionType: "action" }] }));
  expect(filled("imported", WIDE_CARD_MIN_SECTION_CHARS - "goblin".length - 1)).toBe(false);
  expect(filled("imported", WIDE_CARD_MIN_SECTION_CHARS - "goblin".length)).toBe(true);
  expect(filled("homebrew", WIDE_CARD_MIN_SECTION_CHARS - linked.length)).toBe(true);
});

test.each(["{@rule Difficult Terrain|XPHB|term|difficult}", "{@condition prone|XPHB|Prone}"])(
  "an imported link such as %s does not widen a card", tag => {
    const words = tag.slice(tag.lastIndexOf("|") + 1, -1);
    const filled = (length: number) => fillsWideCard(entity({ actions: [{ name: "", description: tag + text(length), actionType: "action" }] }));
    expect(filled(WIDE_CARD_MIN_SECTION_CHARS - words.length - 1)).toBe(false);
    expect(filled(WIDE_CARD_MIN_SECTION_CHARS - words.length)).toBe(true);
  });

test("a card prints gear as its words and says nothing of the summoning spell; a page that links gear keeps the references", () => {
  const gear = "{@item Dagger|XPHB|Daggers} (2), {@item Shield|XPHB}";
  const guard = entity({ printedDetails: { gear, summonedBy: "{@spell Summon Beast|XPHB}" } });
  expect(buildEntityInfoLines(guard)).toEqual([{ label: "Gear", items: ["Daggers (2), Shield"] }]);
  expect(buildEntityInfoLines(guard, { gearLinks: true })).toEqual([{ label: "Gear", items: [gear] }]);
});

test("a printed speed line starts with walking, whatever order the record keeps, and has no walking speed made up", () => {
  expect(formatPrintedSpeedLine(entity({ speeds: { fly: 80, swim: 40, walk: 40 } }))).toBe("40 ft., Fly 80 ft., Swim 40 ft.");
  expect(formatPrintedSpeedLine(entity({ speeds: { fly: 30, swim: 20 } }))).toBe("Fly 30 ft., Swim 20 ft.");
});

describe("buildEntitySections", () => {
  test("each entry points back to the row it was built from, whatever the section order and grouping", () => {
    const sections = buildEntitySections(entity({
      traits: [{ name: "Keen Smell", description: "" }, { name: "Pack Tactics", description: "" }],
      actions: [
        { name: "Parry", description: "", actionType: "reaction" },
        { name: "Bite", description: "", actionType: "action" },
        { name: "Claw", description: "", actionType: "action" },
      ],
      spellcasting: [{ name: "Innate Spellcasting", descriptions: [] }],
    }));

    const origins = Object.fromEntries(sections.flatMap(section => section.entries.map(entry =>
      [entry.kind === "spellcasting" ? entry.spellcasting.name : entry.name, entry.source])));
    expect(origins).toEqual({
      "Keen Smell": { list: "traits", index: 0 },
      "Pack Tactics": { list: "traits", index: 1 },
      Parry: { list: "actions", index: 0 },
      Bite: { list: "actions", index: 1 },
      Claw: { list: "actions", index: 2 },
      "Innate Spellcasting": { list: "spellcasting", index: 0 },
    });
  });
});

describe("entryParts", () => {
  test("text without lists or tables stays one part, single line breaks included", () => {
    expect(entryParts("First line.\nSecond line.")).toEqual([{ type: "text", text: "First line.\nSecond line." }]);
  });

  test("paragraphs, lists and tables are separate parts in their printed order", () => {
    const table = "| d4 | Effect |\n| --- | --- |\n| 1 | Warped |";
    expect(entryParts(`Roll once.\n\n${table}\n\nThen:\n\n- Wait\n- Hide`)).toEqual([
      { type: "text", text: "Roll once." },
      { type: "block", text: table },
      { type: "text", text: "Then:" },
      { type: "block", text: "- Wait\n- Hide" },
    ]);
  });
});
