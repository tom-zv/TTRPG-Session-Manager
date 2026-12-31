import { expect, test } from "vitest";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { castTiming } from "./pcConcentration.js";

const cost = { kind: "charges", amount: 1 } as const;
const wand = (directMagic?: "driftglobe") => ({
  calculated: { itemSpells: [{ rowId: "wand", spells: [{ name: "Bolt", level: 1, cost }] }] },
  inventory: { items: [{ rowId: "wand", rules: { directMagic } }] },
}) as unknown as PcSheet;
const cast: PcSheetCommand = { kind: "castItem", rowId: "wand", name: "Bolt", level: 1, payment: cost, expected: { build: 1, play: 1, inventory: 1 } };

test("an item's spell takes what the catalog prints, and nothing while that is unknown or when the item casts no spell", () => {
  const catalog = () => ({ castingTime: "1 bonus action", level: 1, concentration: false });
  expect(castTiming(wand(), cast, { catalog })?.spends).toBe("bonus");
  expect(castTiming(wand(), cast)?.spends).toBeNull();
  expect(castTiming(wand("driftglobe"), cast, { catalog })).toBeUndefined();
  // What the item prints comes before the spell's, for a long casting too.
  const own = wand();
  own.calculated.itemSpells[0].spells[0].timing = "bonus action";
  expect(castTiming(own, cast, { catalog: () => ({ castingTime: "1 minute", level: 1, concentration: false }) })).toMatchObject({ longCast: false, spends: "bonus" });
  expect(castTiming(wand(), { ...cast, payment: { kind: "charges", amount: 2 } }, { catalog })).toBeUndefined();
});
