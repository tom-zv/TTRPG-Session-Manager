import { useId, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from "react";
import { FiX } from "react-icons/fi";
import { LuSwords } from "react-icons/lu";
import { Button } from "src/components/Button/Button.js";
import styles from "./StatsFrame.module.css";

export const TABS = ["Summary", "Combat Log"] as const;
export type Tab = typeof TABS[number];

/** The name, state and tabs above both panels. The panel scrolls under them, so the caller can put its place back. */
export function StatsFrame({ name, state, tab, onTab, tabRefs, panelRef, notice, onClose, children }: {
  /** Undefined until a read has named the fight. */
  name?: string;
  state?: string;
  tab: Tab;
  onTab: (tab: Tab) => void;
  tabRefs: Record<Tab, RefObject<HTMLButtonElement | null>>;
  panelRef?: Ref<HTMLDivElement>;
  notice?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  function handleKey(event: KeyboardEvent) {
    if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "Summary" : event.key === "End" ? "Combat Log" : tab === "Summary" ? "Combat Log" : "Summary";
    onTab(next);
    tabRefs[next].current?.focus();
  }
  // A held Enter opens something and then presses whatever took its place.
  return <div className={styles.frame} onKeyDownCapture={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
    <header className={styles.header}>
      <span className={styles.crest}><LuSwords aria-hidden /></span>
      <div className={styles.name}><h2>{name ?? "Encounter statistics"}</h2>{state && <small>{state}</small>}</div>
      <Button className={styles.close} variant="ghost" iconOnly icon={<FiX />} aria-label="Close" onClick={onClose} />
      <div className={styles.tabs} role="tablist" aria-label="Encounter statistics views">
        {TABS.map(label => <button key={label} type="button" role="tab" ref={tabRefs[label]} id={`${id}-${label}`}
          aria-selected={tab === label} aria-controls={`${id}-panel`} tabIndex={tab === label ? 0 : -1}
          onClick={() => onTab(label)} onKeyDown={handleKey}>{label}</button>)}
      </div>
    </header>
    {notice}
    <div ref={panelRef} className={styles.panel} role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} tabIndex={0}>
      {children}
    </div>
  </div>;
}

/** Something that failed, over results that stay on screen. */
export function StatsNotice({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return <div className={styles.notice} role="alert"><span>{children}</span>{onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>}</div>;
}

/** In place of a panel: nothing recorded, nothing matching, loading, a failed read or a fight that is gone. */
export function StatsBlank({ title, role, onRetry, children }: {
  title: string; role?: "status" | "alert"; onRetry?: () => void; children?: ReactNode;
}) {
  return <div className={styles.blank} role={role}>
    <h3>{title}</h3>{children && <p>{children}</p>}
    {onRetry && <Button onClick={onRetry}>Retry</Button>}
  </div>;
}
