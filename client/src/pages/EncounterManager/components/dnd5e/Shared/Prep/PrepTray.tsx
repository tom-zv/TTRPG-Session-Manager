import { useEffect, useRef, type ReactNode } from "react";
import { FiX } from "react-icons/fi";
import { ToolClose } from "../toolClose.js";
import styles from "./PrepWorkspace.module.css";

/**
 * A tool's popup above the bottom bar. It is not modal: the shade takes roster clicks and Escape closes
 * it, while the page header stays usable.
 */
export function PrepTray({ title, close, bare, narrow, children }: {
  title: string; close: () => void;
  /** The tool brings its own header with the close button, and fills the popup. */
  bare?: boolean;
  /** The reminders popup is narrower and scrolls inside itself. */
  narrow?: boolean;
  children: ReactNode;
}) {
  const tray = useRef<HTMLDivElement>(null);
  useEffect(() => { (tray.current?.querySelector<HTMLElement>("textarea, [data-focus]") ?? tray.current)?.focus(); }, []);
  return <>
    <div className={styles.shade} aria-hidden="true" onClick={close} />
    <div ref={tray} className={styles.tray} data-bare={bare || undefined} data-narrow={narrow || undefined} role="dialog" aria-label={title} tabIndex={-1} onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      close();
    }}>
      {!bare && <div className={styles.between}>
        <h2>{title}</h2>
        <button type="button" className={styles.link} aria-label="Close" onClick={close}><FiX aria-hidden="true" /></button>
      </div>}
      <ToolClose value={close}>{children}</ToolClose>
    </div>
  </>;
}
