import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { usePlayerLayoutMode } from "./usePlayerLayoutMode.js";

test("a narrow viewport starts in mobile mode even with a mouse", () => {
  installMatchMedia(390);
  const { result } = renderHook(usePlayerLayoutMode);
  expect(result.current).toBe("mobile");
});

test("a touch device switches layouts in both directions at the inclusive 820px boundary", () => {
  installMatchMedia(821, { pointer: "coarse" });
  const { result } = renderHook(usePlayerLayoutMode);
  expect(result.current).toBe("desktop");

  setViewportWidth(820);
  expect(result.current).toBe("mobile");

  setViewportWidth(821);
  expect(result.current).toBe("desktop");
});
