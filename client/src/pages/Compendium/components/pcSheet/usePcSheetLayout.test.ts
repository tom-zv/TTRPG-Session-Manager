import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { usePcSheetLayout, type PcSheetLayout } from "./usePcSheetLayout.js";

// jsdom never measures. This observer reports widths the test chooses, like a browser resizing the sheet.
const observers = new Set<FakeResizeObserver>();
class FakeResizeObserver implements ResizeObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    observers.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
  resize(width: number) {
    const entries = [...this.targets].map(target => ({
      target,
      contentRect: { width } as DOMRectReadOnly,
      contentBoxSize: [{ inlineSize: width, blockSize: 400 }],
      borderBoxSize: [{ inlineSize: width, blockSize: 400 }],
      devicePixelContentBoxSize: [],
    }) as ResizeObserverEntry);
    if (entries.length > 0) this.callback(entries, this);
  }
}

const resizeSheet = (width: number) => act(() => observers.forEach(observer => observer.resize(width)));

const original = globalThis.ResizeObserver;
beforeEach(() => {
  globalThis.ResizeObserver = FakeResizeObserver;
});
afterEach(() => {
  globalThis.ResizeObserver = original;
  observers.clear();
});

function renderLayout(override?: PcSheetLayout) {
  const element = document.createElement("div");
  return renderHook(({ value }) => usePcSheetLayout({ current: element }, value), { initialProps: { value: override } });
}

describe("usePcSheetLayout", () => {
  test("renders medium before the sheet has been measured", () => {
    const { result } = renderLayout();
    expect(result.current).toBe("medium");
  });

  test("follows the sheet container's width", () => {
    const { result } = renderLayout();
    resizeSheet(1200);
    expect(result.current).toBe("wide");
    resizeSheet(800);
    expect(result.current).toBe("medium");
    resizeSheet(360);
    expect(result.current).toBe("compact");
  });

  test("an override wins over the measured width", () => {
    const { result, rerender } = renderLayout("compact");
    resizeSheet(1200);
    expect(result.current).toBe("compact");
    rerender({ value: "wide" });
    resizeSheet(360);
    expect(result.current).toBe("wide");
  });
});
