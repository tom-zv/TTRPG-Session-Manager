import { expect, test } from "vitest";
import { attackDice, attackRoll } from "./strikes.js";

test("Guiding Bolt keeps the higher die and cancellation rolls just one d20", () => {
  const dice = [4, 17, 9, 3, 12, 8];
  const roll = (guided: boolean, mocked: boolean) => Number(attackRoll(2, attackDice(guided, mocked).rolling, undefined, () => dice.shift()!).attackTotal);
  expect(roll(true, false)).toBe(19);
  expect(roll(true, true)).toBe(11);
  expect(roll(false, true)).toBe(5);
  expect(dice).toEqual([8]);
});

test("each incoming attack subtracts one fresh d4 after keeping the d20, even when modifiers cancel", () => {
  const dice = [3, 20, 4, 9, 2, 1, 3];
  const roll = (guided: boolean, mocked: boolean) => attackRoll(1, attackDice(guided, mocked).rolling, 7, () => dice.shift()!);
  expect(roll(true, false)).toMatchObject({ attackTotal: "17", rolledAttack: expect.stringContaining("20") });
  expect(roll(true, true).attackTotal).toBe("8");
  expect(roll(false, false).attackTotal).toBe("-1");
});
