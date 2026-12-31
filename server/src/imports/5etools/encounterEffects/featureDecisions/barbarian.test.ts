import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("Frenzy cannot trigger again on another creature's turn", () => {
  expect(apply("Frenzy").reminders?.[0].text).toMatch(/Reckless Attack.*first Strength-based hit on your own turn/i);
});

test("Intimidating Presence leaves the DC of its repeated save to the table", () => {
  expect(apply("Intimidating Presence", undefined, 17).saves[0].dc).toBeNull();
});

test("Divine Fury carries its printed amount", () => {
  expect(apply("Divine Fury").reminders?.[0].text).toMatch(/1d6 plus half Barbarian level.*Necrotic or Radiant/);
});
