import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDebouncedValue } from "./useDebouncedValue.js";

describe("useDebouncedValue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("returns the first value at once and a changed one only after the pause", () => {
    const { result, rerender } = renderHook(({ text }) => useDebouncedValue(text, 250), { initialProps: { text: "a" } });
    expect(result.current).toBe("a");

    rerender({ text: "ab" });
    act(() => void vi.advanceTimersByTime(200));
    rerender({ text: "abc" });
    act(() => void vi.advanceTimersByTime(200));
    expect(result.current).toBe("a");

    act(() => void vi.advanceTimersByTime(50));
    expect(result.current).toBe("abc");
  });
});
