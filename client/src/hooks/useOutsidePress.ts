import { useEffect, useRef, type RefObject } from "react";
import { useHistoryButtons } from "./useHistoryButtons.js";

interface OutsidePressOptions {
  /** What the mouse's Back button does instead of `onPress`, for example to return the focus too. */
  onBack?: () => void;
  /** Shown by hover alone: Back and Forward close it on their way to the page. */
  isPassing?: boolean;
}

/**
 * Calls `onPress` for a captured `pointerdown` that lands outside every ref, while `active`.
 * Put the trigger in `refs` too, or a press on it closes the menu and its click reopens it.
 * The mouse's Back button closes it from anywhere, and Forward does nothing meanwhile.
 * A press inside `data-outside-press="ignore"` (a notice over the page) does not count, unless a
 * nearer `data-outside-press="count"` says it does.
 * Handles no keys. The latest `onPress` is used without resubscribing.
 */
export function useOutsidePress(
  refs: readonly RefObject<Pick<Node, "contains"> | null>[],
  onPress: (target: Node) => void,
  active = true,
  { onBack, isPassing = false }: OutsidePressOptions = {},
): void {
  const onPressRef = useRef(onPress);
  const refsRef = useRef(refs);
  useEffect(() => {
    onPressRef.current = onPress;
    refsRef.current = refs;
  });

  useEffect(() => {
    if (!active) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (refsRef.current.some(ref => ref.current?.contains(target))) return;
      const marked = target instanceof Element ? target.closest<HTMLElement>("[data-outside-press]") : null;
      if (marked?.dataset.outsidePress === "ignore") return;
      onPressRef.current(target);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [active]);

  useHistoryButtons("overlay", (direction, target) => {
    if (isPassing) onPress(target ?? document.body);
    else if (direction === "back") {
      if (onBack) onBack();
      else onPress(target ?? document.body);
    }
    return !isPassing;
  }, active);
}
