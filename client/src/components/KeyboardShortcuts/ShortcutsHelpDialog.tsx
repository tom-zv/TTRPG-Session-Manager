import React, { useEffect, useId, useMemo, useRef } from "react";
import { FiX } from "react-icons/fi";
import {
  useKeyboardShortcutsContext,
  useShortcutRegistrySnapshot,
} from "src/app/contexts/KeyboardShortcutsContext.js";
import { useCloseOnHistoryBack } from "src/hooks/useHistoryButtons.js";
import type { ShortcutDisplayItem } from "src/services/keyboard/shortcuts.js";
import { KeyHint } from "./KeyHint.js";
import styles from "./ShortcutsHelpDialog.module.css";

interface SectionBlock {
  id: string;
  title: string;
  items: readonly ShortcutDisplayItem[];
}

function pointerOutsideRect(event: PointerEvent, element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * Contextual keyboard shortcuts cheatsheet (`?`). Uses native `<dialog>` with `showModal()` for
 * top-layer rendering, inert background, Escape dismissal, and automatic focus restoration.
 */
export const ShortcutsHelpDialog: React.FC = () => {
  const ctx = useKeyboardShortcutsContext();
  const { groups } = useShortcutRegistrySnapshot();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const helpOpen = ctx?.helpOpen ?? false;
  const closeHelp = ctx?.closeHelp;
  const setHelpDialogElement = ctx?.setHelpDialogElement;
  useCloseOnHistoryBack(() => closeHelp?.(), helpOpen);

  useEffect(() => {
    const dialog = dialogRef.current;
    setHelpDialogElement?.(dialog);
    return () => setHelpDialogElement?.(null);
  }, [setHelpDialogElement]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (helpOpen) {
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
        } else {
          dialog.setAttribute("open", "");
        }
      }
      closeButtonRef.current?.focus();
    } else if (dialog.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
  }, [helpOpen]);

  // Progressive fallback for browsers without `<dialog closedby="any">` (e.g. Safari):
  // require both pointerdown and pointerup outside the dialog box so text-selection drags do not close.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !helpOpen) return;
    if (typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype) {
      return;
    }

    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = pointerOutsideRect(event, dialog);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && pointerOutsideRect(event, dialog)) {
        closeHelp?.();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [helpOpen, closeHelp]);

  const sections = useMemo<SectionBlock[]>(() => {
    const viewByTitle = new Map<string, ShortcutDisplayItem[]>();
    const navItems: ShortcutDisplayItem[] = [];
    const globalItems: ShortcutDisplayItem[] = [];

    for (const group of groups) {
      for (const item of group.items) {
        if (item.section === "view") {
          const existing = viewByTitle.get(group.title);
          if (existing) existing.push(item);
          else viewByTitle.set(group.title, [item]);
        } else if (item.section === "navigation") {
          navItems.push(item);
        } else {
          globalItems.push(item);
        }
      }
    }

    const result: SectionBlock[] = [];
    let index = 0;
    for (const [title, items] of viewByTitle) {
      result.push({ id: `view-${index++}`, title, items });
    }
    if (navItems.length > 0) {
      result.push({ id: "navigation", title: "Navigation", items: navItems });
    }
    if (globalItems.length > 0) {
      result.push({ id: "global", title: "Global", items: globalItems });
    }
    return result;
  }, [groups]);

  // Progressive enhancement: `closedby="any"` allows native click-outside dismissal where supported.
  const closedByProps = { closedby: "any" } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={() => closeHelp?.()}
      {...closedByProps}
    >
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 id={titleId} className={styles.title}>Keyboard shortcuts</h1>
          <p className={styles.subtitle}>Active for this view. Press ? or Esc to close.</p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles.closeButton}
          onClick={() => closeHelp?.()}
          aria-label="Close keyboard shortcuts"
        >
          <FiX aria-hidden="true" />
        </button>
      </header>

      <div className={styles.body}>
        {sections.map((section) => (
          <section key={section.id} className={styles.section} aria-labelledby={`${titleId}-${section.id}`}>
            <h2 id={`${titleId}-${section.id}`} className={styles.sectionTitle}>
              {section.title}
            </h2>
            <dl className={styles.list}>
              {section.items.map((item) => (
                <div key={item.id} className={styles.row}>
                  <dt className={styles.label}>{item.label}</dt>
                  <dd className={styles.keys}>
                    {item.bindings.map((binding, index) => (
                      <React.Fragment key={index}>
                        {index > 0 && <span className={styles.or} aria-hidden="true">/</span>}
                        <KeyHint binding={binding} variant="modal" />
                      </React.Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
};
