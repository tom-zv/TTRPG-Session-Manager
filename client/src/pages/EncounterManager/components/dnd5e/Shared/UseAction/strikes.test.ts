import { expect, test } from "vitest";
import { attackDice, attackRoll } from "./strikes.js";

test("Guiding Bolt keeps the higher die and cancellation rolls just one d20", () => {
  const dice = [4, 17, 9, 3, 12, 8];
  const roll = (guided: boolean, mocked: boolean) => attackRoll(2, attackDice(guided, mocked).rolling, () => dice.shift()!);
  expect(roll(true, false)).toBe(19);
  expect(roll(true, true)).toBe(11);
  expect(roll(false, true)).toBe(5);
  expect(dice).toEqual([8]);
});
