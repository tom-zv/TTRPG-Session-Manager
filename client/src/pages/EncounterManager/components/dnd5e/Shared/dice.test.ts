import { expect, test } from "vitest";
import { rollBurst } from "./dice.js";

test("each 8 rolls another d8, the added ones too, up to the extra dice", () => {
  const roll = (faces: number[], extra: number) => rollBurst({ dice: "2d8", extra }, () => faces.shift()!);
  expect(roll([8, 3, 8, 4], 3)).toBe(23);
  expect(roll([8, 8, 8, 8, 8], 3)).toBe(40);
  expect(roll([8, 8], 0)).toBe(16);
});
