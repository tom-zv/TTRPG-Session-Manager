import { describe, expect, test } from "vitest";
import { rankEntries, repeatedRows, type QuickEntry, type QuickKind } from "./rankEntries.js";

const entry = (kind: QuickKind, id: number, name: string, extra: Partial<QuickEntry> = {}): QuickEntry =>
  ({ key: `${kind}:${id}`, kind, id, name, detail: kind, to: { pathname: "/compendium", search: "" }, ...extra });

const keys = (entries: QuickEntry[]) => entries.map(found => found.key);

describe("rankEntries", () => {
  const entries = [
    entry("item", 1, "Necklace of Fireballs"),
    entry("spell", 2, "Delayed Blast Fireball"),
    entry("spell", 3, "Fireball"),
    entry("creature", 4, "Fire Elemental"),
    entry("spell", 5, "Fire Bolt", { aliases: ["Firebolt"] }),
    entry("spell", 6, "Shield of Faith"),
    entry("item", 7, "Shield"),
    entry("spell", 8, "Shield"),
    entry("item", 9, "+1 Longsword"),
    entry("creature", 11, "Campfire Sprite"),
  ];

  test.each([
    ["an exact name, then a name start, a word start and a part of a name", "fireball", ["spell:3", "spell:2", "item:1"]],
    ["a name start before the same text inside a name", "FIRE", ["creature:4", "spell:5", "spell:3", "spell:2", "item:1", "creature:11"]],
    ["another name after every name match", "firebolt", ["spell:5"]],
    ["every typed word, in any order", "elemental fire", ["creature:4"]],
    ["the spell above the item, both above the longer name", "shield", ["spell:8", "item:7", "spell:6"]],
    ["a name with a sign", "+1 longsword", ["item:9"]],
  ])("lists %s", (_, query, expected) => {
    expect(keys(rankEntries(entries, query))).toEqual(expected);
  });

  test("lists an entry the server found by another name after the name matches", () => {
    const found = [entry("item", 10, "Moon Blade", { aliasMatch: true }), entry("item", 12, "Lunar Sword of Sehanine")];
    expect(keys(rankEntries(found, "lunar"))).toEqual(["item:12", "item:10"]);
  });

  test("lists nothing for empty text", () => {
    expect(rankEntries(entries, "  ")).toEqual([]);
  });

  test("orders equal matches by kind, then name, detail and ID", () => {
    const same = [
      entry("note", 1, "Vale"), entry("item", 1, "Vale"), entry("spell", 1, "Vale"), entry("creature", 1, "Vale"),
      entry("npc", 1, "Vale"), entry("pc", 1, "Vale"), entry("encounter", 1, "Vale"),
    ];
    expect(rankEntries(same, "vale").map(found => found.kind))
      .toEqual(["encounter", "pc", "npc", "creature", "spell", "item", "note"]);

    const spells = [
      entry("spell", 20, "Vale", { detail: "XPHB" }),
      entry("spell", 12, "Vale", { detail: "PHB" }),
      entry("spell", 11, "Vale", { detail: "XPHB" }),
    ];
    expect(keys(rankEntries(spells, "vale"))).toEqual(["spell:12", "spell:11", "spell:20"]);
    expect(keys(rankEntries([...spells].reverse(), "vale"))).toEqual(["spell:12", "spell:11", "spell:20"]);
  });
});

test("rows that read the same show their ID", () => {
  const entries = [
    entry("creature", 1, "Goblin", { detail: "Creature · HB" }),
    entry("creature", 2, "Goblin", { detail: "Creature · HB" }),
    entry("creature", 3, "Goblin", { detail: "Creature · MM" }),
  ];
  expect([...repeatedRows(entries)]).toEqual(["creature:1", "creature:2"]);
});
