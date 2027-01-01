import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validStatChanges } from "shared/domain/dnd5e/statChange.js";
import { FEATURE_HITS } from "./featureHits.js";
import { RAGE_DAMAGE } from "./featureUses/barbarian.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)), "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
const read = <T>(file: string) => JSON.parse(readFileSync(join(data, file), "utf8")) as T;
const cached = existsSync(join(data, "races.json"));

test("Chaos Strike shares Torment’s choice with Aura of Pain on weapon and Ranger spell attacks", () => {
  const [row] = FEATURE_HITS["subclassFeature:torment|demon hunter|wow|demon hunter|wow|7|wow"] ?? [];
  expect(row).toMatchObject({ type: "fire", amount: { count: 1, sides: 8 },
    only: { with: ["meleeWeapon", "rangedWeapon", "meleeSpell", "rangedSpell"] } });
  expect(row.when).toMatch(/once.*turn.*Hunter.s Mark.*Ranger spell attack.*Aura of Pain/i);
});

test("every row is one that an option can hold", () => {
  expect(Object.entries(FEATURE_HITS).filter(([, rows]) => !validStatChanges(rows)).map(([key]) => key)).toEqual([]);
});

describe.skipIf(!cached)("against the pinned records", () => {
  const files = cached ? [...new Set(Object.values(read<Record<string, string>>("class/index.json")))].sort() : [];
  const { rows } = cached ? buildPcCatalogImportPlan({
    classFiles: files.map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"), psionics: read("psionics.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true })) : { rows: [] };
  const byKey = new Map(rows.map(row => [row.key, row.content]));

  test("each reviewed record still exists, holds its rows, and shows the number that a row takes from its card", () => {
    const wrong = Object.entries(FEATURE_HITS).filter(([key, hits]) => {
      const held = byKey.get(key)?.metadata;
      return !held || hits.some(hit => !held.changes?.some(({ row }) => row === hit)) || JSON.stringify(hits).includes('"printed"') && !held.featureDice;
    });
    expect(wrong.map(([key]) => key)).toEqual([]);
  });

  test("the Rage Damage is the column of both class tables", () => {
    for (const source of ["PHB", "XPHB"]) {
      const table = read<{ class: { source: string; classTableGroups: { colLabels: string[]; rows: { value: number }[][] }[] }[] }>("class/class-barbarian.json").class.find(entry => entry.source === source)!;
      const group = table.classTableGroups.find(({ colLabels }) => colLabels.includes("Rage Damage"))!, at = group.colLabels.indexOf("Rage Damage");
      expect(group.rows.map(row => row[at].value)).toEqual(Array.from({ length: 20 }, (_, index) => RAGE_DAMAGE.filter(([level]) => level <= index + 1).at(-1)![1]));
    }
  });
});

test("an extra that each target can take once a turn does not say that it comes once a turn", () => {
  const once = Object.entries(FEATURE_HITS).filter(([key]) => /dreadful strikes|frigid explorer/.test(key)).map(([, [row]]) => row.when);
  expect(once).toEqual(Array(3).fill("once a turn for each creature"));
});
