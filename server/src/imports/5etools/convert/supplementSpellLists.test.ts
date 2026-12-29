import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { buildSpellClassLookup, buildSpellListLookup } from "./spell-converter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data/generated/gendata-spell-source-lookup.json");

test("a published class table adds only the reviewed spell, class, edition and defining book", () => {
  const addition = { definedInSources: ["XGE"] };
  const classes = { Wizard: addition, Druid: { definedInSources: ["TCE"] }, Paladin: addition, Sorcerer: addition };
  const classVariant = { XPHB: classes, PHB: classes, WoW: { Mage: addition }, EFA: { Artificer: addition } };
  const input = {
    xge: {
      "absorb elements": { classVariant, class: { XPHB: { Wizard: true } },
        subclass: { XPHB: { Monk: { AU: { "Mystic Arts": {} } } } } },
      "invented spell": { classVariant },
    },
    phb: { "absorb elements": { classVariant } },
    tce: { "spirit shroud": { classVariant: { PHB: { Paladin: { definedInSources: ["TCE"] } } } } },
  };
  expect(buildSpellClassLookup(input)("Absorb Elements", "XGE")).toEqual(["Artificer", "Wizard"]);
  const lookup = buildSpellListLookup(input);
  expect(lookup("Absorb Elements", "XGE")).toEqual([
    "class:artificer|efa", "class:wizard|xphb", "subclass:mystic arts|monk|xphb|au",
  ]);
  expect(lookup("Invented Spell", "XGE")).toEqual([]);
  expect(lookup("Absorb Elements", "PHB")).toEqual([]);
  expect(lookup("Spirit Shroud", "TCE")).toEqual([]);
});

test.skipIf(!existsSync(data))("the pinned supplement lists agree with class tags and prefer revised printings", () => {
  const input = JSON.parse(readFileSync(data, "utf8")) as Record<string, Record<string, { class?: unknown }>>;
  const direct = buildSpellListLookup(Object.fromEntries(Object.entries(input).map(([book, spells]) =>
    [book, Object.fromEntries(Object.entries(spells).map(([name, entry]) => [name, { class: entry.class }]))])));
  const lookup = buildSpellListLookup(input);
  const tags = buildSpellClassLookup(input);
  const added: Record<string, Record<string, number>> = {};
  for (const [book, spells] of Object.entries(input)) {
    for (const name of Object.keys(spells)) {
      for (const key of lookup(name, book)) {
        if (!key.startsWith("class:") || direct(name, book).includes(key)) continue;
        (added[key] ??= {})[book] = (added[key]?.[book] ?? 0) + 1;
        expect(tags(name, book).map(tag => tag.toLowerCase())).toContain(key.slice(6).split("|")[0]);
      }
    }
  }
  expect(added).toEqual({
    "class:wizard|xphb": { xge: 62, ftd: 6, tce: 7, bmt: 3 },
    "class:druid|xphb": { xge: 37, ftd: 1 },
    "class:artificer|efa": { xge: 13, ftd: 1 },
    "class:paladin|xphb": { xge: 3, tce: 1 },
  });
  const wizard = "class:wizard|xphb";
  const artificer = "class:artificer|efa";
  for (const [prior, current, key, names] of [
    ["XGE", "AU", wizard, ["Catnap", "Enervation", "Illusory Dragon", "Invulnerability", "Negative Energy Flood", "Power Word Pain"]],
    ["TCE", "FRHoF", wizard, ["Blade of Disaster"]],
    ["XGE", "AU", artificer, ["Catnap"]],
    ["XGE", "XPHB", artificer, ["Thunderclap"]],
  ] as const) {
    for (const name of names) {
      expect(lookup(name, current)).toContain(key);
      expect(lookup(name, prior)).not.toContain(key);
    }
  }
});

test("only the three Warcraft Hunter spells lose the revised Ranger list, keeping their Ranger header", () => {
  const entry = { class: { XPHB: { Ranger: true }, PHB: { Ranger: true }, WoW: { Hunter: true } } };
  const spells = { "freezing trap": entry, "serpent sting": entry, "explosive trap": entry, "another trap": entry };
  const input = { wow: spells, other: spells };
  const lookup = buildSpellListLookup(input);
  const tags = buildSpellClassLookup(input);
  const all = ["class:hunter|wow", "class:ranger|phb", "class:ranger|xphb"];
  for (const name of ["Freezing Trap", "Serpent Sting", "Explosive Trap"]) {
    expect(lookup(name, "WoW")).toEqual(["class:hunter|wow", "class:ranger|phb"]);
    expect(tags(name, "WoW")).toEqual(["Ranger"]);
    expect(lookup(name, "Other")).toEqual(all);
  }
  expect(lookup("Another Trap", "WoW")).toEqual(all);
});
