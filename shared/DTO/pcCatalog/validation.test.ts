import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "./validation.js";

const resource = {
  key: "runes", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [{ on: "long", kind: "all" }],
};
const spellcasting = { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3, 4] };
const option = (metadata: object) => ({ kind: "class", name: "Runeguard", description: "A rune-marked warrior.", metadata });

describe("PC catalog class rules", () => {
  test("accepts an authored class with spellcasting, resources and any Hit Die", () => {
    const body = option({ hitDie: { count: 1, faces: 4 }, primaryAbilities: ["str"], spellcasting, resources: [resource] });
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
  });

  test.each([
    ["metadata.hitDie.faces", { hitDie: { count: 1, faces: 7 } }],
    ["metadata.spellcasting.countByLevel", { spellcasting: { ...spellcasting, countByLevel: [] } }],
    ["metadata.spellcasting.countByLevel", { spellcasting: { ...spellcasting, countByLevel: Array<number>(21).fill(1) } }],
    ["metadata.spellcasting.cantripsByLevel.1", { spellcasting: { ...spellcasting, cantripsByLevel: [2, -1] } }],
    ["metadata.spellcasting.slotsByLevel", { spellcasting: { ...spellcasting, progression: "custom" } }],
    ["metadata.spellcasting.slotsByLevel.0", { spellcasting: { ...spellcasting, slotsByLevel: [Array<number>(10).fill(1)] } }],
    ["metadata.spellcasting.multiclassWeight", { spellcasting: { ...spellcasting, progression: "custom", slotsByLevel: [[1]], multiclassWeight: 1.5 } }],
    ["metadata.resources.0.capacity.table.0", { resources: [{ ...resource, capacity: { kind: "table", by: "classLevel", table: [1.5] } }] }],
    ["metadata.resources.0.recovery.0.kind", { resources: [{ ...resource, recovery: [{ on: "long", kind: "some" }] }] }],
    ["metadata.resources.1.key", { resources: [resource, { ...resource, label: "Other" }] }],
  ])("reports malformed rules at %s", (path, metadata) => {
    expect(validatePcCatalogOption(option(metadata))).toMatchObject({ ok: false, issues: [{ path }] });
  });
});

describe("PC catalog equipment suggestions", () => {
  const gear = (equipmentSuggestions: unknown[], list = "equipmentSuggestions") =>
    ({ kind: "background", name: "Entertainer", description: "A performer.", metadata: { [list]: equipmentSuggestions } });

  test("takes item links and text entries that name no item, side by side", () => {
    const body = gear([{ kind: "text", label: "Musical instrument", group: "A" }, { name: "Costume", source: "XPHB", quantity: 2, group: "A" },
      { kind: "text", label: "11 GP", group: "A" }, { kind: "text", label: "sticks of incense", quantity: 5 }]);
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
  });

  test.each([
    ["an item link without its source", [{ name: "Costume" }], "metadata.equipmentSuggestions.0.source"],
    ["a text entry that also names an item", [{ kind: "text", label: "Costume", name: "Costume", source: "XPHB" }], "metadata.equipmentSuggestions.0.name"],
    ["a text entry without text", [{ kind: "text", label: " " }], "metadata.equipmentSuggestions.0.label"],
    ["an unknown entry kind", [{ kind: "coins", label: "11 GP" }], "metadata.equipmentSuggestions.0.kind"],
  ])("refuses %s", (_case, entries, path) => {
    expect(validatePcCatalogOption(gear(entries))).toMatchObject({ ok: false, issues: [{ path }] });
  });

  test("a spell suggestion still names a spell: text is equipment only", () => {
    expect(validatePcCatalogOption(gear([{ kind: "text", label: "Any cantrip" }], "spellSuggestions")))
      .toMatchObject({ ok: false, issues: [{ path: "metadata.spellSuggestions.0.kind" }] });
  });
});
