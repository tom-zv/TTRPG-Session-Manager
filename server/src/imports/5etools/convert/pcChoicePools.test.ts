import { expect, test } from "vitest";
import { editionOf, poolFor, toolPools } from "./pcChoicePools.js";
import { createSourceFilter, defaultExclusions } from "./source-filter.js";

const files = [
  { baseitem: [
    { name: "Glassblower's Tools", source: "PHB", type: "AT", rarity: "none" },
    { name: "Lute", source: "PHB", type: "INS" },
    { name: "Lute", source: "XPHB", type: "INS|XPHB" },
    { name: "Horn", source: "PHB", type: "INS", reprintedAs: ["Horn|XPHB"] },
    { name: "Birdpipes", source: "SCAG", type: "INS" },
    { name: "Festival Drum", source: "THIRD", type: "INS" },
    { name: "Enchanted Harp", source: "PHB", type: "INS", rarity: "rare" },
    { name: "Cittern", source: "FRHoF", type: "INS|XPHB" },
  ] },
  { item: [
    { name: "Lute", source: "PHB", type: "INS" },
    { name: "Dice Set", source: "PHB", type: "GS" },
    { name: "Herbalism Kit", source: "PHB", type: "T" },
  ] },
];

const pools = toolPools(files, createSourceFilter({ exclude: [...defaultExclusions(), "THIRD"] }));
const context = (source: string, edition?: string) => ({ row: { edition: editionOf({ edition }, source) }, pools });

test("a SCAG standard language excludes Draconic and Common Sign Language while an XPHB choice offers both", () => {
  const standard = (source: string, edition?: string) => poolFor("language", "anyStandard", context(source, edition))?.map(value => value.label);
  const classic = standard("SCAG");
  expect(classic).toContain("Common");
  expect(classic).not.toContain("Draconic");
  expect(classic).not.toContain("Common Sign Language");
  const modern = standard("XPHB");
  expect(modern).toEqual(expect.arrayContaining(["Draconic", "Common Sign Language"]));
  expect(standard("WBtW")).toEqual(classic);
  expect(standard("FRHoF")).toEqual(modern);
  // EFA is a 2024 book: known, so no unknown-edition fallback (15-R10). An explicit edition still wins.
  expect(editionOf({}, "EFA")).toBe("2024");
  expect(editionOf({ edition: "classic" }, "EFA")).toBe("2014");
  expect(standard("EFA")).toEqual(modern);
  expect(standard("SCAG", "one")).toEqual(modern);
  expect(standard("XPHB", "classic")).toEqual(classic);
  // Grung, Locathah, Tortle and Plane Shift: Dominaria are 2014 species books (C14-6-R7).
  for (const book of ["OGA", "LR", "TTP", "PSD"]) expect(editionOf({}, book)).toBe("2014");
  expect(editionOf({}, "Unknown")).toBeUndefined();
  expect(standard("Unknown")).toEqual(modern);
  const draconic = { category: "language", value: "language:draconic", label: "Draconic" };
  expect(poolFor("language", "anyExotic", context("SCAG"))).toContainEqual(draconic);
  expect(poolFor("language", "any", context("SCAG"))).toContainEqual(draconic);
});

test("excluded PHB tools supply only proficiency values, within their family and printing", () => {
  const classic = context("SCAG");
  expect(poolFor("tool", "anyArtisansTool", classic)).toStrictEqual([
    { category: "tool", value: "tool:glassblower-s-tools", label: "Glassblower's Tools" },
  ]);
  expect(poolFor("tool", "anyMusicalInstrument", classic)).toStrictEqual([
    { category: "tool", value: "tool:lute", label: "Lute" },
    { category: "tool", value: "tool:horn", label: "Horn" },
    { category: "tool", value: "tool:birdpipes", label: "Birdpipes", item: { name: "Birdpipes", source: "SCAG" } },
  ]);
  expect(poolFor("tool", "anyGamingSet", classic)?.map(value => value.label)).toEqual(["Dice Set"]);
  expect(poolFor("tool", "any", classic)?.map(value => value.label).sort()).toEqual([
    "Birdpipes", "Dice Set", "Glassblower's Tools", "Herbalism Kit", "Horn", "Lute", "Vehicles (Land)", "Vehicles (Water)",
  ]);
  // The 2024 Player's Handbook lists no vehicles among its tools.
  expect(poolFor("tool", "any", context("XPHB"))?.map(value => value.item)).toEqual([
    { name: "Lute", source: "XPHB" }, { name: "Cittern", source: "FRHoF" },
  ]);
});

test("including PHB restores selected tool links but does not override reprint or narrow source filters", () => {
  const selected = toolPools(files, createSourceFilter({ exclude: defaultExclusions(["PHB"]), only: ["PHB", "XPHB"] }));
  const classic = { ...context("PHB"), pools: selected };
  expect(poolFor("tool", "anyMusicalInstrument", classic)?.map(value => value.item)).toEqual([
    { name: "Lute", source: "PHB" }, undefined,
  ]);
  expect(poolFor("tool", "anyArtisansTool", classic)).toMatchObject([
    { value: "tool:glassblower-s-tools", item: { name: "Glassblower's Tools", source: "PHB" } },
  ]);
  expect(poolFor("tool", "any", { ...context("XPHB"), pools: selected })?.map(value => value.label)).toEqual(["Lute"]);
});

test("a reprinted classic instrument keeps its proficiency without an item link only when its supplement is kept", () => {
  const instruments = [{ item: [
    { name: "Yarting", source: "SCAG", type: "INS", reprintedAs: ["Yarting|FRHoF"] },
    { name: "Yarting", source: "FRHoF", type: "INS|XPHB" },
  ] }];
  const kept = toolPools(instruments, createSourceFilter());
  const excluded = toolPools(instruments, createSourceFilter({ only: ["FRHoF", "MOT"] }));
  // "Any" also has the vehicles, which are no items.
  const items = (key: string, from: typeof kept) => poolFor("tool", key, { ...context("MOT"), pools: from })?.filter(value => !value.value.startsWith("tool:vehicles-"));
  for (const key of ["anyMusicalInstrument", "any"]) {
    expect(items(key, kept)).toStrictEqual([
      { category: "tool", value: "tool:yarting", label: "Yarting" },
    ]);
    expect(items(key, excluded)).toEqual([]);
  }
  expect(poolFor("tool", "anyMusicalInstrument", { ...context("FRHoF"), pools: kept })).toMatchObject([
    { item: { name: "Yarting", source: "FRHoF" } },
  ]);
});
