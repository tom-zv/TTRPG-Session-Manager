import { describe, expect, test } from "vitest";
import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { pcOffSchoolExcess, pcSchoolRule } from "./pcSchoolRules.js";

const knight: PcCatalogOptionSummary = {
  id: 1, kind: "subclass", name: "Eldritch Knight", source: "PHB", origin: "imported",
  parent: { id: 2, kind: "class", name: "Fighter", source: "PHB", origin: "imported" },
};
const rule = pcSchoolRule(knight)!;

describe("the 2014 school limit", () => {
  test("belongs to the unchanged PHB subclasses, on either printing of their class", () => {
    expect(rule.schools).toEqual(["abjuration", "evocation"]);
    expect(pcSchoolRule({ ...knight, name: "Arcane Trickster", parent: { ...knight.parent!, name: "Rogue" } })?.schools)
      .toEqual(["enchantment", "illusion"]);
    for (const other of [
      { origin: "edited" as const }, { origin: "homebrew" as const }, { source: "XPHB" }, { name: "Champion" },
      { parent: { ...knight.parent!, source: "WOW" } }, { parent: undefined },
    ]) expect(pcSchoolRule({ ...knight, ...other })).toBeUndefined();
    expect(pcSchoolRule({ ...knight, parent: { ...knight.parent!, source: "XPHB" } })).toBe(rule);
  });

  test.each([[3, 1], [7, 1], [8, 2], [13, 2], [14, 3], [20, 4]])("a level %i character may hold %i spells from any school", (level, free) => {
    const off = Array.from({ length: free }, () => "necromancy");
    expect(pcOffSchoolExcess(rule, level, [...off, "evocation", "abjuration", undefined])).toBeUndefined();
    expect(pcOffSchoolExcess(rule, level, [...off, "necromancy"])).toEqual({ off: free + 1, free });
  });
});
