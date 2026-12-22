import { useEffect, useRef, type ReactNode } from "react";
import { FiX } from "react-icons/fi";
import styles from "./PrepWorkspace.module.css";

/**
 * A tool's popup above the bottom bar. It is not modal: the shade takes roster clicks and Escape closes
 * it, while the page header stays usable.
 */
export function PrepTray({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const tray = useRef<HTMLDivElement>(null);
  useEffect(() => { (tray.current?.querySelector("textarea") ?? tray.current)?.focus(); }, []);
  return <>
    <div className={styles.shade} aria-hidden="true" onClick={close} />
    <div ref={tray} className={styles.tray} role="dialog" aria-label={title} tabIndex={-1} onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      close();
    }}>
      <div className={styles.between}>
        <h2>{title}</h2>
        <button type="button" className={styles.link} aria-label="Close" onClick={close}><FiX aria-hidden="true" /></button>
      </div>
      {children}
    </div>
  </>;
}
