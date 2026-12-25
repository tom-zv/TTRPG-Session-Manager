import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";

/** A command bar button that opens a popover of editor commands. `focusText` returns to the editor text. */
export function useEditorMenu(focusText: () => void) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<"pointer" | "keyboard" | null>(null);
  const anchor = useMemo((): PopoverAnchor => ({
    getBoundingClientRect: () => triggerRef.current?.getBoundingClientRect() ?? new DOMRect(),
    contains: node => triggerRef.current?.contains(node) ?? false,
    focus: options => {
      if (opened === "pointer") focusText();
      else triggerRef.current?.focus(options);
    },
  }), [focusText, opened]);
  const anchorRef = useRef<PopoverAnchor | null>(anchor);
  useLayoutEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  useLayoutEffect(() => {
    if (opened === "keyboard") contentRef.current?.querySelector("button")?.focus();
  }, [opened]);

  return {
    id,
    triggerRef,
    contentRef,
    anchorRef,
    opened,
    /** For the button's click. A press from the keyboard is a click without a count. */
    toggle: ({ detail }: { detail: number }) => setOpened(opened ? null : detail === 0 ? "keyboard" : "pointer"),
    close: () => setOpened(null),
  };
}
