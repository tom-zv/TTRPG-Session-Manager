import { expect, test } from "vitest";
import { apply } from "../../../../../tests/fixtures/featurePresets.js";

test("Tactical Master lasts to the Fighter's next turn, with the numbers of the chosen mastery", () => {
  expect(apply("Tactical Master").duration).toEqual({ kind: "nextTurn", anchor: "source", boundary: "start" });
  expect(apply("Tactical Master", "slow").reminders?.[0].text).toMatch(/10 feet/);
});
