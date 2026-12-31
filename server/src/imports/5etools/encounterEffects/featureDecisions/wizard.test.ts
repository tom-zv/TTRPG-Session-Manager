import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("the Wizard's reminders carry the printed amounts", () => {
  expect(apply("Overchannel").reminders?.[0].text).toMatch(/Maximum damage.*turn cast.*ignoring Resistance and Immunity/);
  expect(apply("Arcane Ward").reminders?.[0].text).toMatch(/after your resistances.*twice the slot level/);
});

test("Sculpt Spells and Improved Illusions are tracked without granting a condition", () => {
  for (const name of ["Sculpt Spells", "Improved Illusions"]) expect(apply(name).conditions).toEqual([]);
});
