import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("the Druid's forms end with their user's incapacity, and Wild Shape with death too", () => {
  expect(apply("Starry Form", "dragon").endsWhen).toEqual(["sourceIncapacitated"]);
  expect(apply("Wild Shape", "circle-forms").endsWhen).toEqual(["sourceDead", "sourceIncapacitated"]);
});

test("Wild Shape carries its printed limits", () => {
  expect(apply("Wild Shape").reminders?.[0].text).toMatch(/No spellcasting/);
  expect(apply("Wild Shape", "circle-forms").reminders?.[0].text).toMatch(/higher of the Beast's AC and 13 \+ Wisdom/);
});
