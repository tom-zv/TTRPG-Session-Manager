import React from "react";
import { useShortcutRegistrySnapshot } from "src/app/contexts/KeyboardShortcutsContext.js";
import { KeyHint } from "./KeyHint.js";
import styles from "./ChordHud.module.css";

/**
 * Sleek bottom-right chord HUD shown only after pressing a chord prefix (e.g. `g`) and pausing
 * briefly. Fast typists never see a flash; learners get instant contextual destinations.
 */
export const ChordHud: React.FC = () => {
  const { pendingChord } = useShortcutRegistrySnapshot();

  if (!pendingChord || !pendingChord.visible || pendingChord.options.length === 0) {
    return null;
  }

  return (
    <div className={styles.hud} role="status" aria-live="polite">
      <span className={styles.prefix}>
        <KeyHint keys={[pendingChord.prefix.toUpperCase()]} variant="hud" />
        <span className={styles.prefixLabel}>Go to</span>
      </span>
      <ul className={styles.options}>
        {pendingChord.options.map((option) => (
          <li key={option.key} className={styles.option}>
            <KeyHint keys={[option.key.toUpperCase()]} variant="hud" />
            <span className={styles.optionLabel}>{option.label}</span>
          </li>
        ))}
      </ul>
      <span className={styles.dismissHint}>Esc</span>
    </div>
  );
};
