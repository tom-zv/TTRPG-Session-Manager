import type { RollMode } from "shared/domain/encounters/dnd5e/useAction/types.js";
import styles from "./RollSwitch.module.css";

/** Adds the GM's reason to the ones already shown beside the roll. */
export function RollSwitch({ label, mode, change, disabled }: {
  label: string; mode?: RollMode; change: (mode?: RollMode) => void; disabled?: boolean;
}) {
  return <label className={styles.choice}>GM
    <select aria-label={`Roll mode for ${label}`} disabled={disabled} value={mode ?? ""}
      onChange={({ target: { value } }) => change(value === "higher" || value === "lower" ? value : undefined)}>
      <option value="">Normal</option>
      <option value="higher">Advantage</option>
      <option value="lower">Disadvantage</option>
    </select>
  </label>;
}
