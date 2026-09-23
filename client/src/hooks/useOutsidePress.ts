import { useEffect, useRef, type RefObject } from "react";

/**
 * Calls `onPress` for a captured `pointerdown` that lands outside every ref, while `active`.
 * Put the trigger in `refs` too, or a press on it closes the menu and its click reopens it.
 * Handles no keys. The latest `onPress` is used without resubscribing.
 */
export function useOutsidePress(
  refs: readonly RefObject<Pick<Node, "contains"> | null>[],
  onPress: (target: Node) => void,
  active = true,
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
      onPressRef.current(target);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [active]);
}
