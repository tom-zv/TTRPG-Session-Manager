import { expect, test } from "vitest";
import { expiryText, spanText } from "./effectText.js";

test.each([
  [1, "1 round"], [99, "99 rounds"], [100, "10 minutes"], [599, "59 minutes"], [600, "1 hour"], [4795, "7 hours 59 minutes"],
  [14405, "1 day"], [5_270_399, "365 days 23 hours"], [5_270_400, "366 days"],
])("%i rounds read as %s", (rounds, text) => {
  expect(spanText(rounds)).toBe(text);
});

test("a duration given in minutes reads the same way before it starts", () => {
  const expiry = (count: number, kind: "minutes" | "rounds" = "minutes") => expiryText({ kind, count, anchor: "source", boundary: "start" }, { source: "Seren", name: () => undefined });
  expect(expiry(1)).toBe("Expires after 1 minute, at the start of Seren’s turn");
  expect(expiry(109, "rounds")).toBe("Expires after 109 rounds, at the start of Seren’s turn");
  expect(expiry(480)).toBe("Expires after 8 hours, at the start of Seren’s turn");
});
