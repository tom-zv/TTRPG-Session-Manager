import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("the Rogue's repeated saves leave their DC to the table", () => {
  for (const name of ["Rend Mind", "Cunning Strike Poison"]) expect(apply(name, undefined, 17).saves[0].dc).toBeNull();
});

test("Mage Hand Legerdemain keeps invisibility optional on the hand and names its control", () => {
  const hand = apply("Mage Hand Legerdemain");
  expect(hand).toMatchObject({ duration: { count: 10 }, conditions: [], concentration: false });
  expect(hand.reminders?.[0].text).toMatch(/may make the hand invisible/i);
  expect(hand.reminders?.[0].text).toMatch(/control.*bonus action/i);
  expect(hand.reminders?.[0].text).not.toMatch(/30 feet/i);
});

test("Stealth Attack is tracked without granting a condition", () => {
  expect(apply("Stealth Attack").conditions).toEqual([]);
});

test("Psychic Whispers leaves its rolled hours to the table", () => {
  expect(apply("Psychic Whispers").reminders?.[0].text).toMatch(/die in hours/i);
});
