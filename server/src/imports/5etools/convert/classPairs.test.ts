import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The replacements and armor models as the pinned records print them (TCE pp. 15, 30, 55-57, EFA p. 15, WoW). Needs the
// importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(filter = createSourceFilter({ exclude: [], includeReprinted: true })): PcCatalogImportRow[] {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  return buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], filter).rows;
}

/** Each pair a row asks, as `printed / replacement`. */
const pairs = (row: PcCatalogImportRow) => (row.content.metadata.groups ?? []).filter(group => group.printed)
  .map(group => group.alternatives.map(alternative => alternative.label).join(" / "));
const progression = (row: PcCatalogImportRow) => row.references.flatMap(({ relation, target }) =>
  relation === "progression" || relation === "grant" ? [target.key.split(":")[1].split("|")[0]] : []);

describe.skipIf(!existsSync(join(data, "class/index.json")))("printed replacements and armor models", () => {
  const rows = () => new Map(pinnedRows().map(row => [row.key, row]));

  test("every 2014 Cleric domain offers Blessed Strikes against its own level 8 feature, and each row stays valid", () => {
    const all = [...rows().values()];
    const domains = all.filter(row => row.kind === "subclass" && pairs(row).some(pair => pair.endsWith("/ Blessed Strikes")));
    expect(domains.map(row => pairs(row).join()).filter(pair => pair === "Divine Strike / Blessed Strikes")).toHaveLength(12);
    expect(domains.map(row => pairs(row).join()).filter(pair => pair === "Potent Spellcasting / Blessed Strikes")).toHaveLength(7);
    expect(domains.every(row => row.references.some(reference => reference.target.key === "class:cleric|phb"))).toBe(true);
  });

  test("the 2014 Ranger and Beast Master ask their pairs, and their later improvements follow each side", () => {
    const all = rows();
    const ranger = all.get("class:ranger|phb")!;
    expect(pairs(ranger)).toEqual(["Favored Enemy / Favored Foe", "Natural Explorer / Deft Explorer", "Primeval Awareness / Primal Awareness",
      "Hide in Plain Sight / Nature's Veil"]);
    const side = (key: string) => ranger.content.choices.flatMap(choice => choice.kind === "catalog" && choice.key.startsWith(key)
      && "positions" in choice ? choice.positions.map(position => `${ranger.references[position].target.key.split(":")[1].split("|")[0]} ${choice.level}`) : []);
    expect(side("replaces-natural-explorer-replacement")).toEqual(["deft explorer 1", "deft explorer improvement 6", "deft explorer improvement 10"]);
    expect(side("replaces-favored-enemy-printed")).toEqual(["favored enemy 1", "favored enemy and natural explorer improvements 6", "favored enemy improvement 14"]);
    expect(pairs(all.get("subclassFeature:beast master|ranger|phb|beast master|phb|3|phb")!)).toEqual(["Ranger's Companion / Primal Companion"]);
  });

  test("a selection without the optional printing keeps the printed features without a question", () => {
    const all = new Map(pinnedRows(createSourceFilter({})).map(row => [row.key, row]));
    for (const row of all.values()) expect(pairs(row)).toEqual([]);
  });

  test("WoW: Totems and Pet Specialization leave the base classes, and Totems takes Primal Knowledge's place for the Shaman", () => {
    const all = rows();
    const has = (key: string, name: string) => progression(all.get(key)!).includes(name);
    expect([has("class:barbarian|xphb", "totems"), has("class:barbarian|xphb", "primal knowledge")]).toEqual([false, true]);
    expect([has("class:shaman|wow", "totems"), has("class:shaman|wow", "primal knowledge")]).toEqual([true, false]);
    expect([has("class:ranger|xphb", "pet specialization"), has("class:hunter|wow", "pet specialization")]).toEqual([false, false]);
    expect([has("class:hunter|wow", "roving"), has("subclass:beast master|hunter|wow|wow", "pet specialization")]).toEqual([true, true]);
    expect(all.get("subclass:beast master|hunter|wow|wow")!.content.metadata.replacesClassFeatures).toEqual([{ name: "Roving", source: "XPHB", level: 6 }]);
    expect(all.get("subclass:hunter|hunter|wow|wow")!.content.metadata.replacesClassFeatures).toBeUndefined();
  });

  test("each edition asks one armor model, which Perfected Armor follows", () => {
    const all = rows();
    const row = (edition: "tce" | "efa", name: string, level: number) => all.get(`subclassFeature:${name}|artificer|${edition}|armorer|${edition}|${level}|${edition}`)!;
    const efa = row("efa", "armor model", 3);
    expect(efa.content.choices.map(choice => "positions" in choice ? [choice.key, choice.count, choice.positions.length] : [])).toEqual([["armor-model", 1, 3]]);
    expect(row("efa", "perfected armor", 15).content.metadata.resources?.map(resource => [resource.key, resource.branch?.alternativeId]))
      .toEqual([["guardian", "guardian"], ["infiltrator", "infiltrator"]]);
    const tce = row("tce", "armor model", 3);
    expect(tce.content.metadata.groups?.[0].alternatives.map(alternative => alternative.label)).toEqual(["Guardian", "Infiltrator"]);
    expect(tce.content.choices.map(choice => "positions" in choice ? choice.positions.length : 0)).toEqual([2, 3]);
    expect(row("tce", "perfected armor", 15).content.choices.map(choice => choice.key)).toEqual(["armor-model"]);
  });

  test("every row with a pair or an armor model package passes the catalog's own validation", () => {
    for (const row of rows().values()) {
      if (!row.content.metadata.groups?.some(group => group.printed !== undefined || group.id === "armor-model")) continue;
      const result = validatePcCatalogOption({ kind: row.kind, name: row.name, description: "Rules.", level: row.level, metadata: row.content.metadata,
        choices: row.content.choices.map(choice => "positions" in choice
          ? (({ positions, ...rest }) => ({ ...rest, optionIds: positions.map(position => position + 1) }))(choice) : choice) } as never);
      expect([row.key, "issues" in result ? result.issues : []]).toEqual([row.key, []]);
    }
  });
});
