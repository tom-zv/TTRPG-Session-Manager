import { useEffect, type RefObject } from "react";
import { useStableCallback } from "src/hooks/useStableCallback.js";

/** Escape takes back one step inside a dialog before it closes the dialog. A held key takes back one, not all of them. */
export function useEscapeStep(inside: RefObject<HTMLElement | null>, active: boolean, back: () => void) {
  const step = useStableCallback(back);
  useEffect(() => {
    if (!active) return;
    const press = (event: KeyboardEvent) => {
      // A dialog on top has its own Escape, and makes everything under it inert.
      if (event.key !== "Escape" || event.isComposing || !inside.current || inside.current.closest("[inert]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) step();
    };
    document.addEventListener("keydown", press, true);
    return () => document.removeEventListener("keydown", press, true);
  }, [inside, active, step]);
}
