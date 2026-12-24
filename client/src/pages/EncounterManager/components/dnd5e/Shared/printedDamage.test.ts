import { expect, test } from "vitest";
import { parseAmount } from "./amount.js";
import { printedEdits, rollPrinted, typePrinted, type PrintedHit } from "./printedDamage.js";

const hit = (...parts: PrintedHit["parts"]): PrintedHit => ({ name: "Bite", text: "", parts });
/** Each die shows the next of these, over and over. */
const shows = (...faces: number[]) => { let next = 0; return () => faces[next++ % faces.length]!; };

test("a critical doubles the dice and neither the modifier nor a flat amount", () => {
  const critical = rollPrinted(hit({ type: "piercing", dice: "2d10+5", average: 16 }, { type: "fire", average: 3 }), "critical", shows(1, 2, 3, 4));
  expect(critical.fields).toMatchObject([{ value: "15", how: "1 + 2 + 3 + 4 + 5" }, { value: "3" }]);
  expect(printedEdits(critical)).toEqual({ input: "1+2+3+4+5+3", parts: [{ input: "15", damageType: "piercing" }], remainder: "fire" });
});

test("a part below nothing counts as nothing and is left out", () => {
  const rolled = rollPrinted(hit({ type: "slashing", dice: "1d4-3" }, { type: "fire", dice: "1d6-1" }), "roll", shows(1, 4));
  expect(rolled.fields.map(field => field.value)).toEqual(["0", "3"]);
  expect(printedEdits(rolled)).toEqual({ input: "4-1", parts: [], remainder: "fire" });
});

test("a sum too long to send, or a typed division, goes in as the total the fields show", () => {
  const many = rollPrinted(hit({ type: "fire", dice: "40d100" }), "roll", () => 100);
  expect(printedEdits(many).input).toBe("4000");
  const halves = typePrinted(typePrinted(rollPrinted(hit({ type: "fire", average: 1 }, { type: "cold", average: 1 })), 0, "5/2"), 1, "5/2");
  expect(printedEdits(halves)).toEqual({ input: "4", parts: [{ input: "2", damageType: "fire" }], remainder: "cold" });
});

test("a field that is no amount leaves no amount to send", () => {
  const rolled = rollPrinted(hit({ type: "fire", average: 7 }, { type: "cold", average: 2 }));
  for (const value of ["", "(1", "3-5"]) {
    expect(parseAmount(printedEdits(typePrinted(rolled, 1, value)).input)).toBeNull();
  }
});
