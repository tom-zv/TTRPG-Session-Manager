import { expect, test } from "vitest";
import { parseAmount } from "./amount.js";

test("the HP editor rejects a zero result unless clearing temporary HP is allowed", () => {
  expect(parseAmount("1/2")).toBeNull();
  expect(parseAmount("1/2", true)).toBe(0);
});
