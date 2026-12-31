import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("the angel's own form imposes nothing, and its aura frightens", () => {
  expect(apply("Avenging Angel")).toMatchObject({ conditions: [], duration: { count: 100 } });
  expect(apply("Frightful Aura")).toMatchObject({ conditions: [{ name: "frightened" }], duration: { count: 10 } });
});

test("Holy Nimbus says whose saves it helps with", () => {
  expect(apply("Holy Nimbus").reminders?.[0].text).toMatch(/save a Fiend or Undead forces/);
});
