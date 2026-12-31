import { expect, test } from "vitest";
import { compilePacks } from "./compile.js";
import { fixturePack } from "./packTypes.js";

function viper() {
  const { inventory, pack } = fixturePack();
  pack.effects[0].preset.variants = [{ key: "deep", name: "Deep", rules: {} }];
  pack.reviews[1].outcomes.push({ key: "deep", effectKey: "sleep", variantKey: "deep", disambiguator: "sleep" });
  return { pack, compile: () => compilePacks(inventory, [pack]) };
}

test("the base mapping alone cannot cover a missing variant or its review", () => {
  const { pack, compile } = viper();
  expect(compile().report.errors).toEqual([]);
  const preset = pack.effects[0].preset;
  const variants = preset.variants;
  delete preset.variants;
  expect(compile().report.errors).toContainEqual(expect.stringContaining("missing variant deep"));
  preset.variants = variants;
  const review = pack.reviews.find(row => row.outcomes.length > 1)!;
  review.outcomes = review.outcomes.filter(row => row.key !== "deep");
  expect(compile().report.errors).toContainEqual(expect.stringMatching(/unreviewed variant.*deep/));
});

test("changing the reviewed digest invalidates a pack even when every source still resolves", () => {
  const { pack, compile } = viper();
  pack.inputDigest = "0".repeat(64);
  expect(compile().report.errors).toEqual([expect.stringContaining("stale input digest")]);
});
