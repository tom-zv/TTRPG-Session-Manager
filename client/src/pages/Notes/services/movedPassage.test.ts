import { expect, test } from "vitest";
import { movedLine } from "./movedPassage.js";

const before = "# Harbour\n\nThe captain waits.\n\n## Fog\n\nIt rolls in.\n";

test("A line is followed through a change above it, below it and around it.", () => {
  const fog = 5;
  expect(movedLine(before, "Weather: bad\n\n" + before, fog)).toBe(7);
  expect(movedLine(before, before + "\nThe end.\n", fog)).toBe(5);
  // Changed above and below at once, and with Windows breaks.
  expect(movedLine(before, "Weather: bad\r\n\r\n# Harbour\r\n\r\nThe captain waits.\r\n\r\n## Fog\r\n\r\nIt lifts.\r\n", fog)).toBe(7);
});

test("A line that is gone gives the nearest place the text still has.", () => {
  expect(movedLine(before, "# Harbour\n", 7)).toBe(2);
  expect(movedLine(before, "", 5)).toBe(1);
});
