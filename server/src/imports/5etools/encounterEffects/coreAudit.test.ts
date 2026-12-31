import { expect, test } from "vitest";
import { spellCandidates } from "../../../../tests/fixtures/bookSpells.js";
import { loadPacks } from "./audit.js";
import { fixturePack } from "./packTypes.js";
import { unavailableGroups } from "./registry.js";
import { installPacks } from "./seed.js";

test("strict mode loads all reviewed families and refuses a substituted inventory before installation", async () => {
  const { inventory } = fixturePack();
  inventory.candidates.push(...spellCandidates);
  const compiled = await loadPacks(["--strict"], inventory);
  const { errors, families, missingSources } = compiled.report;
  expect(families.map(row => row.family)).toEqual(["features", "items", "monsters"]);
  expect(errors.filter(error => error.includes("stale input digest"))).toHaveLength(3);
  // Only the monsters' partition is counted from the inventory it is given.
  expect(errors.filter(error => error.includes("expected reviewed partition"))).toEqual([expect.stringContaining("monsters: ")]);
  expect(errors.some(error => error.includes("Candidate identity drift"))).toBe(true);
  expect(errors.some(error => error.includes("Unexpected core reference"))).toBe(true);
  expect(errors).toContain("Unavailable core sources changed");
  expect(missingSources).toEqual(["legendaryGroup:glass den|xmm"]);
  expect(families.flatMap(row => row.exclusions).some(row => missingSources.includes(row.candidateId))).toBe(false);
  await expect(installPacks(compiled)).rejects.toThrow(/Effect audit failed/);
});

test("replacing one unavailable group cannot pass by preserving the total", async () => {
  const { inventory } = fixturePack();
  inventory.candidates.push(...spellCandidates);
  inventory.missingSources = [...unavailableGroups.slice(1), ...inventory.missingSources].sort();
  const { report } = await loadPacks(["--strict"], inventory);
  expect(report.missingSources).toHaveLength(23);
  expect(report.errors).toContain("Unavailable core sources changed");
});
