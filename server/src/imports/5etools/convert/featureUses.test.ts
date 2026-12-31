import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { paysFor } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { printedNeeds } from "shared/domain/dnd5e/featureUse.js";
import { FEATURE_USE_KEYS } from "./featureUses.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The reviewed uses against the pinned 5etools records. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(): PcCatalogImportRow[] {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  return buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true })).rows;
}

describe.skipIf(!existsSync(join(data, "class/index.json")))("the reviewed uses of features", () => {
  test("each is on a real record, valid, paid by a counter of the feature or its class, and rests on numbers its card shows", () => {
    const rows = pinnedRows();
    const byKey = new Map(rows.map(row => [row.key, row]));
    expect(rows.filter(row => row.content.metadata.uses).map(row => row.key).sort()).toEqual([...FEATURE_USE_KEYS].sort());
    const problems = FEATURE_USE_KEYS.flatMap(key => {
      const { kind, name, level, content } = byKey.get(key)!;
      const { uses = [], featureDice, featureValues = [], resources = [] } = content.metadata;
      const valid = validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata: { uses } } as never);
      const holders = rows.filter(owner => owner.references.some(({ target }) => target.key === key));
      const shown = { dice: featureDice ? 1 : 0, dc: 0, attack: 0 };
      for (const value of featureValues) if (value.kind !== "number") shown[value.kind]++;
      return [
        ...valid.ok ? [] : [`${key}: ${JSON.stringify(valid)}`],
        ...holders.length ? [] : [`${key}: nobody holds it`],
        ...uses.flatMap(use => {
          const needs = printedNeeds(use);
          const unpaid = holders.filter(holder => use.cost && ![...resources, ...holder.content.metadata.resources ?? []].some(({ key: found }) => paysFor(found, use.cost!.pool)));
          return [...unpaid.map(holder => `${key}: no counter of ${holder.key} pays`),
            ...(["dice", "dc", "attack"] as const).filter(number => needs[number] && shown[number] !== 1).map(number => `${key}: its card shows ${shown[number]} of ${number}`)];
        }),
      ];
    });
    expect(problems).toEqual([]);
  });
});
