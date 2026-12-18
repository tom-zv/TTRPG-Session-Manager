import { expect, test } from "vitest";
import { parseAmount } from "./amount.js";

test.each([
  ["(14+9)/2", 11], ["1 + 3 * 4", 13], ["12/2/3", 2], ["1/3*3", 1],
  ["(1-3)*(2-5)", 6], ["2147483647", 2147483647],
] as const)("evaluates %s with one final floor", (input, expected) => {
  expect(parseAmount(input)).toBe(expected);
});

test.each(["", "1 2", "1.5", "-1", "1-2", "(1-2)/3", "1/0", "3/(2-2)", "Infinity",
  "1e4", "1+", "()2", "2(3)", "2**2", "(2+3", "3)", "alert(1)", "2147483648",
  "2147483647+1", "2*2147483647/2", "1+".repeat(64)+"1", "(".repeat(17)+"1"+")".repeat(17),
])("refuses %s even for temporary HP", input => {
  expect(parseAmount(input, true)).toBeNull();
});

test("only temporary HP accepts a zero result", () => {
  expect(parseAmount("1/2")).toBeNull();
  expect(parseAmount("1/2", true)).toBe(0);
});
