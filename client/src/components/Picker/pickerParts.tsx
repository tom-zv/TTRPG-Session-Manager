import { Fragment, type ReactNode } from "react";
import { FiCloudRain, FiCrosshair, FiLayers, FiMusic, FiVolume2 } from "react-icons/fi";
import type { PickerKind } from "./soundTree.js";
import styles from "./Picker.module.css";

export function kindIcon(kind: PickerKind): ReactNode {
  switch (kind) {
    case "playlist":
      return <FiMusic aria-hidden="true" />;
    case "ambience":
      return <FiCloudRain aria-hidden="true" />;
    case "sfx":
      return <FiVolume2 aria-hidden="true" />;
    case "macro":
      return <FiLayers aria-hidden="true" />;
    case "encounter":
      return <FiCrosshair aria-hidden="true" />;
  }
}

/** Class and attribute that give an element `--kind-color`. */
export const kindProps = (kind: PickerKind, className = "") => ({
  className: `${styles.kind} ${className}`,
  "data-kind": kind,
});

interface PickerRowContentProps {
  /** Before the text: an icon, a number or a control. */
  lead: ReactNode;
  title: ReactNode;
  secondary?: ReactNode;
  /** After the text: details, badges, key hint. */
  children?: ReactNode;
}

/** The inside of a list row: lead, one or two lines of text, trailing details. */
export function PickerRowContent({ lead, title, secondary, children }: PickerRowContentProps) {
  return (
    <>
      {lead}
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{title}</span>
        {secondary && <span className={styles.rowSecondary}>{secondary}</span>}
      </span>
      <span className={styles.rowTrailing}>{children}</span>
    </>
  );
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Marks the query, and each of its words, in `text`. */
export function highlightMatch(text: string, query: string): ReactNode {
  const trimmed = query.trim();
  if (!trimmed || !text) return text;

  const terms = [...new Set([trimmed, ...trimmed.split(/\s+/)])].sort((a, b) => b.length - a.length);
  const regex = new RegExp(terms.map(escapeRegExp).join("|"), "gi");

  const parts: ReactNode[] = [];
  let lastIndex = 0;
  for (const { 0: matched, index } of text.matchAll(regex)) {
    if (index > lastIndex) parts.push(text.slice(lastIndex, index));
    parts.push(<mark key={index} className={styles.matchHighlight}>{matched}</mark>);
    lastIndex = index + matched.length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

export function modifierKeyLabel(): "⌘" | "Ctrl" {
  return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
}

/** Scrolls only `container`, and only as far as `element` needs. */
export function keepInView(container: HTMLElement | null, element: Element | null) {
  if (!container || !element || !container.contains(element)) return;
  const viewport = container.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  if (rect.bottom > viewport.bottom) container.scrollTop += rect.bottom - viewport.bottom;
  else if (rect.top < viewport.top) container.scrollTop += rect.top - viewport.top;
}

export interface KeyHint {
  keys: string[];
  label: string;
}

/** A picker's bottom row: keycap hints, then its buttons. */
export function PickerFooter({ hints, children }: { hints: KeyHint[]; children?: ReactNode }) {
  return (
    <div className={styles.footer}>
      <div className={styles.footerHints} aria-hidden="true">
        {hints.map((hint, index) => (
          <Fragment key={hint.label}>
            {index > 0 && <span className={styles.hintSep}>·</span>}
            <span className={styles.hintGroup}>
              <span className={styles.hintKeys}>
                {hint.keys.map(key => <kbd key={key} className={styles.kbd}>{key}</kbd>)}
              </span>
              <span>{hint.label}</span>
            </span>
          </Fragment>
        ))}
      </div>
      {children && <div className={styles.footerActions}>{children}</div>}
    </div>
  );
}
