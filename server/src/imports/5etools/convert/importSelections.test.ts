import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter, defaultExclusions, type SourceFilter } from "./source-filter.js";

// What the normal import and the wider one (2014 core books and reprints) make of the same pinned 5etools records. It
// needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(filter: SourceFilter): Map<string, PcCatalogImportRow> {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  const { rows } = buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], filter);
  return new Map(rows.map(row => [row.key, row]));
}

describe.skipIf(!existsSync(data))("the normal and the wider import of the pinned records", () => {
  const [normal, wider] = existsSync(data)
    ? [createSourceFilter({}), createSourceFilter({ exclude: defaultExclusions(["legacy"]), includeReprinted: true })].map(pinnedRows)
    : [new Map<string, PcCatalogImportRow>(), new Map<string, PcCatalogImportRow>()];

  const offers = (rows: Map<string, PcCatalogImportRow>, key: string) => {
    const row = rows.get(key)!;
    return row.content.choices.flatMap(choice => "positions" in choice ? choice.positions.map(position => row.references[position].target.key) : []);
  };

  test("no choice of the normal import offers nothing", () => {
    const empty = [...normal.values()].flatMap(row => row.content.choices.flatMap(choice => {
      if (choice.kind === "catalog") return choice.positions.some(position => normal.has(row.references[position].target.key)) ? [] : [`${row.key} ${choice.key}`];
      if ((choice.kind !== "feat" && choice.kind !== "optionalFeature") || !choice.filter.families.length) return [];
      const offered = [...normal.values()].some(other => other.kind === choice.kind && other.families.some(family => choice.filter.families.includes(family)));
      return offered ? [] : [`${row.key} ${choice.key}`];
    }));
    expect(empty).toEqual([]);
  });

  test("choices that reprints emptied offer the reprinting feats, and the wider import keeps the printed records", () => {
    const swords = "subclass:swords|bard|xphb|xge";
    expect(offers(normal, swords)).toEqual(["feat:dueling|xphb", "feat:two-weapon fighting|xphb"]);
    expect(normal.get("subclassFeature:fighting style|bard|phb|swords|xge|3|xge")!.content.choices).toEqual([]);
    expect(wider.get(swords)!.content.choices).toMatchObject([{ kind: "optionalFeature", filter: { families: ["FS:B"] } }]);
    for (const [background, feats] of [["rewarded", ["lucky", "magic initiate", "skilled"]], ["ruined", ["alert", "skilled", "tough"]]] as const) {
      const key = `background:${background}|bmt`;
      expect(offers(normal, key)).toEqual(feats.map(feat => `feat:${feat}|xphb`));
      expect(offers(wider, key)).toEqual(feats.map(feat => `feat:${feat}|phb`));
    }
  });

  test("an option both imports hold has the same price in each", () => {
    const price = (row: PcCatalogImportRow) => JSON.stringify(row.content.metadata.consumes ?? []);
    const differ = [...normal].filter(([key, row]) => wider.has(key) && price(row) !== price(wider.get(key)!)).map(([key]) => key);
    expect(differ).toEqual([]);
  });

  test.each([
    ["warping implosion|sorcerer|phb|aberrant mind|tce|18|tce", 5], ["trance of order|sorcerer|phb|clockwork soul|tce|14|tce", 5],
    ["clockwork cavalcade|sorcerer|phb|clockwork soul|tce|18|tce", 7], ["lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq", 5],
    ["empowered healing|sorcerer|phb|divine soul|xge|6|xge", 1],
  ])("%s links the Sorcery Points its text names", (key, amount) => {
    for (const rows of [normal, wider]) {
      expect(rows.get(`subclassFeature:${key}`)!.content.metadata.consumes).toEqual([{ resourceKey: "sorcery-points", amount }]);
    }
  });

  /** `arms of hadar@6 1`: the spell, the Sorcerer level and the points of a grant paid with Sorcery Points. */
  const forPoints = (key: string) => (wider.get(key)!.content.metadata.spellSuggestions ?? []).map(({ name, level, spellGrant }) => {
    expect(spellGrant).toMatchObject({ withSlot: false, levelBasis: "classLevel", terms: { kind: "resource", resourceKey: "sorcery-points" } });
    return `${name}@${level} ${spellGrant!.terms!.kind === "resource" ? spellGrant!.terms!.amount : ""}`;
  });

  test("XPHB Psionic Sorcery casts each levelled Psionic Spell for its level in points, and TCE marks its dynamic payment", () => {
    expect(forPoints("subclassFeature:psionic sorcery|sorcerer|xphb|aberrant|xphb|6|xphb").map(line => line.toLowerCase())).toEqual([
      "arms of hadar@6 1", "dissonant whispers@6 1", "calm emotions@6 2", "detect thoughts@6 2", "hunger of hadar@6 3", "sending@6 3",
      "evard's black tentacles@7 4", "summon aberration@7 4", "rary's telepathic bond@9 5", "telekinesis@9 5",
    ]);
    const tce = wider.get("subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce")!.content.metadata;
    expect(tce.psionicSorcery).toBe(true);
    expect(tce.spellSuggestions).toBeUndefined();
  });

  test("Eyes of the Dark casts Darkness for 2 Sorcery Points beside the slot", () => {
    expect(forPoints("subclassFeature:eyes of the dark|sorcerer|phb|shadow|xge|1|xge")).toEqual(["darkness@3 2"]);
  });

  test("Waxing and Waning casts each phase's level 1 spell once a Long Rest, and the Lunar list is not named for one phase", () => {
    const row = wider.get("subclassFeature:waxing and waning|sorcerer|phb|lunar|dsotdq|6|dsotdq")!;
    expect(row.content.metadata.spellSuggestions!.map(({ name, level, spellGrant }) => [name, level, spellGrant?.terms, spellGrant?.withSlot]))
      .toEqual(["shield", "ray of sickness", "color spray"].map(name => (
        [name, 6, { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "long", per: "spell" }, false])));
    const lunar = normal.get("subclass:lunar|sorcerer|xphb|dsotdq")!.content.metadata;
    expect([...new Set(lunar.spellSuggestions!.map(spell => spell.group))]).toEqual(["Lunar Spells"]);
    expect(lunar.spellGroups).toMatchObject([{ label: "Lunar Spells" }]);
  });

  test.each(["subclass:great old one|warlock|xphb|xphb", "subclass:great old one|warlock|wow|wow"])("%s keeps Hex prepared, so slots cast it", key => {
    expect(normal.get(key)!.content.metadata.spellSuggestions!.filter(spell => spell.name === "hex"))
      .toMatchObject([{ level: 10, mode: "prepared" }]);
  });

  test("Pact of the Legion casts Find Familiar as a Magic action, with no slot and no ritual of its own", () => {
    expect(normal.get("optionalFeature:pact of the legion|wow")!.content.metadata.spellSuggestions)
      .toMatchObject([{ name: "find familiar", spellGrant: { terms: { kind: "chain", noRitual: true }, withSlot: false } }]);
  });

  test.each([
    "cutting words|bard|xphb|lore|xphb|3|xphb", "peerless skill|bard|xphb|lore|xphb|14|xphb", "mobile flourish|bard|phb|swords|xge|3|xge",
    "inspiring movement|bard|xphb|dance|xphb|6|xphb", "tandem footwork|bard|xphb|dance|xphb|6|xphb", "mantle of inspiration|bard|xphb|glamour|xphb|3|xphb",
  ])("%s shows the Bardic Inspiration die", key => {
    expect(normal.get(`subclassFeature:${key}`)!.content.metadata.featureDice)
      .toEqual(normal.get("classFeature:bardic inspiration|bard|xphb|1|xphb")!.content.metadata.featureDice);
  });
});
