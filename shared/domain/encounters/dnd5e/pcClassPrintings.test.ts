import { expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { pcWithOptionMarks } from "./pcAcquire/marks.js";
import { classPrintings, FIGHTER_MARK } from "./pcClassPrintings.js";
import { FIGHTER_USE_MARK } from "./pcFighterResources.js";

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

test("the class mark and a feature's use mark stay on their own origins when acquired and updated", () => {
  const option = (changes: Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail => ({
    id: 1, name: "Fighter", source: "XPHB", kind: "class", origin: "imported", revision: 1, choices: [], sections: [], references: [],
    metadata: {}, ...changes,
  });
  const fighter = option({});
  const feature = option({ name: "Relentless", kind: "subclassFeature", metadata: { fighterUse: "relentless" } });
  const origins = [fighter, feature].map(held => pcWithOptionMarks<PcOrigin>({ name: held.name, catalogId: 1 }, held));
  expect(origins.map(origin => origin.applied)).toEqual([[FIGHTER_MARK + "XPHB"], [FIGHTER_USE_MARK + "relentless"]]);
  // Update reads the marks again from the option: neither prefix takes the other's.
  expect(pcWithOptionMarks(origins[0], fighter)).toBe(origins[0]);
  expect(pcWithOptionMarks(origins[1], feature)).toBe(origins[1]);
});
