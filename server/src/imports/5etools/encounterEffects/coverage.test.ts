import { expect, test } from "vitest";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { registry } from "./registry.js";

function entangle() {
  const data = { spell: [{ name: "Entangle", source: "XPHB" }] };
  const scan = enumerateInventory([{ path: "fixture", data }]);
  const pack = registry.spells(scan.candidates);
  const inventory = { ...scan, ref: "fixture", inputDigest: pack.inputDigest };
  pack.reviews = pack.reviews.filter(row => row.candidateId === scan.candidates[0].id);
  pack.effects = pack.effects.filter(row => row.key === "entangle");
  return { pack, compile: () => compilePacks(inventory, [pack]) };
}

test("the area mapping alone cannot cover a missing failed-save variant or its review", () => {
  const { pack, compile } = entangle();
  expect(compile().report.errors).toEqual([]);
  const preset = pack.effects[0].preset;
  const variants = preset.variants;
  delete preset.variants;
  expect(compile().report.errors).toContainEqual(expect.stringContaining("missing variant initial-failure"));
  preset.variants = variants;
  pack.reviews[0].outcomes = pack.reviews[0].outcomes.filter(row => row.key !== "initial-failure");
  expect(compile().report.errors).toContainEqual(expect.stringMatching(/unreviewed variant.*initial-failure/));
});

test("changing the reviewed digest invalidates a pack even when every source still resolves", () => {
  const { pack, compile } = entangle();
  pack.inputDigest = "0".repeat(64);
  expect(compile().report.errors).toEqual([expect.stringContaining("stale input digest")]);
});
