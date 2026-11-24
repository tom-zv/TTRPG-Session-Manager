import React from "react";
import { formatBindingTokens, type ShortcutBinding } from "src/services/keyboard/shortcuts.js";
import styles from "./KeyHint.module.css";

interface KeyHintProps {
  /** Render a structured shortcut binding or simple literal keycap labels (e.g. `["/"]`). */
  binding?: ShortcutBinding;
  keys?: readonly string[];
  /** Visual density: `inline` hides on touch/coarse pointers; `modal` and `hud` always show. */
  variant?: "inline" | "button" | "modal" | "hud";
  className?: string;
}

/**
 * Crisp keyboard keycap hint. Inline variants automatically stay hidden on touch-only devices so
 * mobile player surfaces never show irrelevant desktop keycaps.
 */
export const KeyHint: React.FC<KeyHintProps> = ({
  binding,
  keys,
  variant = "inline",
  className,
}) => {
  const formatted = binding ? formatBindingTokens(binding) : null;
  const parts = formatted ? formatted.parts : (keys ?? []);
  const isChord = formatted?.kind === "chord";

  if (parts.length === 0) return null;

  return (
    <span
      className={[styles.group, styles[variant], className].filter(Boolean).join(" ")}
      aria-hidden="true"
    >
      {parts.map((part, index) => (
        <React.Fragment key={`${part}-${index}`}>
          {index > 0 && (
            <span className={styles.separator}>
              {isChord ? "then" : "+"}
            </span>
          )}
          <kbd className={styles.kbd}>{part}</kbd>
        </React.Fragment>
      ))}
    </span>
  );
};
