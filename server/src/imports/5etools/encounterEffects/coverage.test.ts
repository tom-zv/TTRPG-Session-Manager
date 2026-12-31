import { expect, test } from "vitest";
import { castSpell } from "../../../../tests/fixtures/bookSpells.js";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { registry } from "./registry.js";

function harpy() {
  const data = { monster: [{ name: "Harpy", source: "XMM", action: [{ name: "Luring Song" }] }] };
  const scan = enumerateInventory([{ path: "fixture", data }]);
  const pack = registry.monsters(scan.candidates, castSpell);
  const inventory = { ...scan, ref: "fixture", inputDigest: pack.inputDigest };
  pack.reviews = pack.reviews.filter(row => scan.candidates.some(({ id }) => id === row.candidateId));
  pack.effects = pack.effects.filter(row => row.key === "harpy-luring-song");
  return { pack, compile: () => compilePacks(inventory, [pack]) };
}

test("the base mapping alone cannot cover a missing variant or its review", () => {
  const { pack, compile } = harpy();
  expect(compile().report.errors).toEqual([]);
  const preset = pack.effects[0].preset;
  const variants = preset.variants;
  delete preset.variants;
  expect(compile().report.errors).toContainEqual(expect.stringContaining("missing variant lured"));
  preset.variants = variants;
  const review = pack.reviews.find(row => row.outcomes.length > 1)!;
  review.outcomes = review.outcomes.filter(row => row.key !== "lured");
  expect(compile().report.errors).toContainEqual(expect.stringMatching(/unreviewed variant.*lured/));
});

test("changing the reviewed digest invalidates a pack even when every source still resolves", () => {
  const { pack, compile } = harpy();
  pack.inputDigest = "0".repeat(64);
  expect(compile().report.errors).toEqual([expect.stringContaining("stale input digest")]);
});
