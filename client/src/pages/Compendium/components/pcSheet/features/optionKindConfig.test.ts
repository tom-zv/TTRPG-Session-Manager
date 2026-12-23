import { expect, test } from "vitest";
import type { PcCatalogKind, PcCatalogOptionSummary, PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import { CATALOG_IDS, catalogOptions } from "../testSupport/catalogFixtures.js";
import { familyName } from "./familyNames.js";
import { formatOptionMeta, sanitizeQueryForKind, visibleFiltersForKind } from "./optionKindConfig.js";

const filterState = {
  q: "magic", source: "XPHB", edition: "2024", parentId: 2, family: "EI", level: 3,
  campaignId: 5, limit: 30, offset: 30,
} satisfies PcCatalogQuery;
const common = ["q", "edition", "source"];

test.each<[PcCatalogKind, (keyof typeof filterState)[]]>([
  ["class", []],
  ["subclass", []],
  ["species", []],
  ["lineage", []],
  ["background", []],
  ["feat", ["family"]],
  ["classFeature", ["parentId", "level"]],
  ["subclassFeature", ["parentId", "level"]],
  ["optionalFeature", ["parentId", "level", "family"]],
])("restricting the search to %s drops stale filters but retains scope and pagination", (kind, extras) => {
  const filters = visibleFiltersForKind(kind);
  expect(filters).toEqual([...common, ...extras]);

  const query = { ...filterState, kind };
  const sanitized = sanitizeQueryForKind(query);
  expect(Object.keys(sanitized).sort()).toEqual([...common, ...extras, "kind", "campaignId", "limit", "offset"].sort());
  expect(query).toEqual({ ...filterState, kind });
  expect(sanitized).toMatchObject({
    kind, q: "magic", edition: "2024", source: "XPHB", campaignId: 5, limit: 30, offset: 30,
    ...Object.fromEntries(extras.map(key => [key, filterState[key]])),
  });
});

test("a mixed-kind search keeps every filter and labels a result's kind", () => {
  expect(visibleFiltersForKind("")).toEqual(expect.arrayContaining([...common, "kind", "level", "family", "parentId"]));
  expect(sanitizeQueryForKind(filterState)).toEqual(filterState);
  const acolyte = catalogOptions().find(option => option.id === CATALOG_IDS.acolyte)!;
  expect(formatOptionMeta(acolyte)).toBe("Background · XPHB · 2024");
  expect(formatOptionMeta(acolyte, "background")).toBe("XPHB · 2024");
});

test("a fixed-kind subtitle only shows metadata relevant to that kind", () => {
  const options = catalogOptions();
  const fighter = options.find(option => option.id === CATALOG_IDS.fighter)!;
  const champion = options.find(option => option.id === CATALOG_IDS.champion)!;
  const initiate = options.find(option => option.id === CATALOG_IDS.magicInitiate)!;
  const feature: PcCatalogOptionSummary = { ...champion, kind: "classFeature", name: "Improved Critical" };

  expect(formatOptionMeta(fighter, "class")).toBe("XPHB · 2024");
  expect(formatOptionMeta({ ...fighter, metadata: { hitDie: { count: 1, faces: 10 } } }, "class")).toBe("d10 Hit Die · XPHB · 2024");
  expect(formatOptionMeta(champion, "subclass")).toBe("Fighter · XPHB · 2024");
  expect(formatOptionMeta(feature, "classFeature")).toBe("Fighter · Level 3 · XPHB · 2024");
  expect(formatOptionMeta(initiate, "feat")).toBe("Origin feat · XPHB · 2024");
});

test("the psionic families and Renown Perks are named in words", () => {
  expect(["PSI:T", "PSI:D", "RP", "FS:B"].map(familyName)).toEqual(["Psionic talent", "Psionic discipline", "Renown perk", "Fighting style"]);
});
