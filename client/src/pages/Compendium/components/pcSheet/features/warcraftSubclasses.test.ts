import { expect, test } from "vitest";
import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { warcraftSubclasses } from "./warcraftSubclasses.js";

test.each([["Monk", "Warrior of Mystic Brews"], ["Paladin", "Oath of the Holy"]])(
  "%s has one visible copy of %s, retaining a lone, edited or separately browsed link", (owner, name) => {
    const native: PcCatalogOptionSummary = {
      id: 3, kind: "subclass", name, source: "WoW", origin: "imported",
      parent: { id: 1, kind: "class", name: owner, source: "WoW", origin: "imported" },
    };
    const borrowed = { ...native, id: 4, parent: { ...native.parent!, id: 2, source: "XPHB" } };
    const other = { ...borrowed, name: "Warrior of Mercy", id: 5 };
    const both = [borrowed, other, native];
    expect(warcraftSubclasses(both, 1)).toEqual([other, native]);
    expect(warcraftSubclasses([borrowed], 1)).toEqual([borrowed]);
    expect(warcraftSubclasses(both, 2)).toEqual(both);
    expect(warcraftSubclasses(both, undefined)).toEqual(both);
    expect(warcraftSubclasses([{ ...native, placement: { hidden: true, campaignId: 3 } }, borrowed], 1)).toContain(borrowed);
    expect(warcraftSubclasses([native, { ...borrowed, origin: "edited" }], 1)).toHaveLength(2);
    expect(warcraftSubclasses([{ ...native, origin: "edited" }, borrowed], 1)).toHaveLength(2);
    expect(warcraftSubclasses([native, { ...borrowed, source: "XPHB" }], 1)).toHaveLength(2);
    expect(warcraftSubclasses([native, { ...borrowed, parent: { ...borrowed.parent, name: "Fighter" } }], 1)).toHaveLength(2);
  },
);
