import { expect, test } from "vitest";
import { affectedLabel } from "./actionKinds.js";

test("only Bless is described by its die", () => {
  expect(affectedLabel("xphb/bless", "Bless")).toBe("+1d4 from Bless");
  expect(affectedLabel("xphb/hold-person", "Another spell")).toBe("Affected by Another spell");
});
