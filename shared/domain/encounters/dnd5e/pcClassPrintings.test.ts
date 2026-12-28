import { expect, test } from "vitest";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { classPrintings, FIGHTER_MARK } from "./pcClassPrintings.js";

test("the level-up picker leaves out both printings once a Fighter is held, linked or only marked", () => {
  const row = (name: string, source: string, origin: "imported" | "homebrew" = "imported"): PcCatalogOptionIdentity =>
    ({ id: 1, name, source, kind: "class", origin });
  const rule = classPrintings.find(({ names }) => names.includes("Fighter"))!;
  const entry = (applied?: string[]): PcClass =>
    ({ id: "a" as PcClassId, level: 1, hitDie: 10, origin: { name: "Fighter", catalogId: 1, applied, choices: [] } });
  expect(rule.holds(entry([FIGHTER_MARK + "WoW"]))).toBe(true);
  expect(rule.holds(entry(), row("Warrior", "WoW"))).toBe(true);
  expect(rule.holds(entry(), row("Fighter", "XPHB", "homebrew"))).toBe(false);
  expect(rule.holds(entry())).toBe(false);
  expect([row("Fighter", "XPHB"), row("Warrior", "WoW")].every(rule.printing)).toBe(true);
  expect([row("Fighter", "PHB"), row("Warrior", "WoW", "homebrew")].some(rule.printing)).toBe(false);
});
