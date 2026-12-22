import { expect, test } from "vitest";
import { formatItemType } from "./itemFormat.js";

test("a magic variant without a printed rarity says so, and a single item keeps the word magic", () => {
  expect(formatItemType({ kind: "family", rarity: "unknown (magic)" })).toBe("Magic variant, rarity not stated");
  expect(formatItemType({ kind: "concrete", category: "other", rarity: "unknown (magic)" })).toBe("Other, unknown (magic)");
});
