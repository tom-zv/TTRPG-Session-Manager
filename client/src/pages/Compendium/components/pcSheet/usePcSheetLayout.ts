import { useLayoutEffect, useState, type RefObject } from "react";

export type PcSheetLayout = "compact" | "medium" | "wide";

/** Container inline size to layout (surfaces U2). */
export function pcSheetLayoutForWidth(width: number): PcSheetLayout {
  if (width >= 960) return "wide";
  if (width >= 600) return "medium";
  return "compact";
}

/**
 * Follows the sheet container's width, not the viewport. `override` fixes the layout (tests, the
 * quick sheet). Before the first measurement the layout is `medium`.
 */
export function usePcSheetLayout(ref: RefObject<HTMLElement | null>, override?: PcSheetLayout): PcSheetLayout {
  const [measured, setMeasured] = useState<PcSheetLayout | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (override || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const width = entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      setMeasured(pcSheetLayoutForWidth(width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, override]);

  return override ?? measured ?? "medium";
}
