import { expect, test } from "vitest";
import { catalogDetailsFrom } from "./catalogAdapter.js";
import { catalogOption } from "./testSupport/catalogFixtures.js";

test("only errors without usable detail need retry, while hidden options stay unavailable", () => {
  const cached = catalogOption({ id: 4, kind: "class", name: "Hexer", source: "HB", origin: "homebrew" });
  const details = catalogDetailsFrom([1, 2, 3, 4], [
    { status: "success", data: null, isFetching: false },
    { status: "error", data: undefined, isFetching: false },
    { status: "error", data: null, isFetching: false },
    { status: "error", data: cached, isFetching: false },
  ], () => {});
  expect(details.retryable).toEqual(new Set([2, 3]));
  expect(details.failed).toEqual(new Set([1, 2, 3]));
  expect(details.options.get(4)?.name).toBe("Hexer");
});
