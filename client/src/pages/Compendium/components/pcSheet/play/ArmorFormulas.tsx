import { useId } from "react";
import type { PcArmorId, PcCalculatedSheet } from "shared/DTO/pcSheets/types.js";
import styles from "./ArmorFormulas.module.css";

/** An ineligible choice stays selected until its equipment requirements are met again. */
export function ArmorFormulas({ ac, disabled, select }: {
  ac: PcCalculatedSheet["ac"];
  disabled: boolean;
  select: (id: PcArmorId | undefined) => void;
}) {
  const name = useId();
  if (!ac.formulas.length) return null;
  return (
    <fieldset className={styles.choices} disabled={disabled || ac.manual !== undefined}>
      <legend>Armor calculation</legend>
      {ac.manual !== undefined && <p>Clear manual AC in Details to use a calculation.</p>}
      <label>
        <input type="radio" name={name} checked={!ac.selectedId} onChange={() => select(undefined)} />
        Equipment or unarmored
      </label>
      {ac.options.map(option => (
        <label key={option.id}>
          <input type="radio" name={name} checked={ac.selectedId === option.id} onChange={() => select(option.id)} />
          {option.label} · {option.total} {option.condition}
        </label>
      ))}
      {ac.formulas.map(entry => (
        <label key={entry.id}>
          <input type="radio" name={name} checked={ac.selectedId === entry.id} onChange={() => select(entry.id)} />
          <span>{entry.label} · {entry.eligible ? `AC ${entry.total}` : `${entry.reason} Fallback AC ${entry.total}.`}</span>
        </label>
      ))}
    </fieldset>
  );
}
