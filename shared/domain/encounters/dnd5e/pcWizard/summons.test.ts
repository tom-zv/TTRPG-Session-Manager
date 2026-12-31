import { expect, test } from "vitest";
import type { PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { summonsSpirit } from "./summons.js";

const spell = (source: string, name: string): PcSpell => ({
  id: "off-list" as PcSpellId, source, name, level: 3, availability: "alwaysPrepared",
  magic: { school: "conjuration", castingUnit: "action", damage: [] },
});

test.each([
  ["XPHB", "Summon Dragon", true], ["FTD", "Summon Draconic Spirit", true], ["TCE", "Summon Shadowspawn", true],
  ["TCE", "Summon Beast", true], ["AU", "Summon Plant", true],
  ["XPHB", "Giant Insect", false], ["XPHB", "Find Steed", false], ["XGE", "Summon Greater Demon", false],
  ["XPHB", "Summon Draconic Spirit", false], ["TCE", "Summon Dragon", false],
] as const)("%s %s summons a spirit with its own stat block: %s", (source, name, expected) => {
  expect(summonsSpirit(spell(source, name))).toBe(expected);
});
