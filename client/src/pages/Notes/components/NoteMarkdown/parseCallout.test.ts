import { expect, test } from "vitest";
import { parseCallout } from "./parseCallout.js";

test("A callout shows its title and keeps its type.", () => {
  expect(parseCallout("[!warning] Careful\nThe floor is wet.")).toEqual({
    type: "warning",
    title: "Careful",
    rest: "The floor is wet.",
  });
  expect(parseCallout("[!tip]-")).toEqual({ type: "tip", title: "Tip", rest: "" });
  expect(parseCallout("Just a quote")).toBeNull();
});
