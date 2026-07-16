import { useId } from "react";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { ResourceConfig } from "./buildChanges.js";
import styles from "./FeaturesTab.module.css";

/** The form's draft: `null` means the grant tracks no uses. Capacity stays text until valid. */
export type ResourceDraft = { capacity: string; recovery: ResourceConfig["recovery"]; pinned: boolean } | null;

export const draftFromConfig = (config: ResourceConfig | undefined): ResourceDraft =>
  config ? { capacity: String(config.capacity), recovery: config.recovery, pinned: config.pinned } : null;

/** The config, `undefined` for no uses, or an error message for an invalid capacity. */
export function resourceFromDraft(draft: ResourceDraft): ResourceConfig | undefined | { error: string } {
  if (!draft) return undefined;
  const capacity = Number(draft.capacity);
  if (draft.capacity.trim() === "" || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > PC_LIMITS.charges) {
    return { error: `Uses must be a whole number from 1 to ${PC_LIMITS.charges}.` };
  }
  return { capacity, recovery: draft.recovery, pinned: draft.pinned };
}

const RECOVERY_OPTIONS: { value: ResourceConfig["recovery"]; label: string }[] = [
  { value: "short", label: "Short rest" },
  { value: "long", label: "Long rest" },
  { value: "dawn", label: "Dawn" },
  { value: "manual", label: "Manual" },
];

type ResourceConfigFieldsProps = {
  value: ResourceDraft;
  onChange: (value: ResourceDraft) => void;
  error?: string;
  disabled?: boolean;
};

/** Optional limited uses for a grant: capacity, recovery and whether Play shows the counter. */
export function ResourceConfigFields({ value, onChange, error, disabled }: ResourceConfigFieldsProps) {
  const capacityId = useId();
  const recoveryId = useId();
  const errorId = useId();
  return (
    <fieldset className={styles.fieldset} disabled={disabled}>
      <legend>Limited uses</legend>
      <label className={styles.checkRow}>
        <input
          type="checkbox"
          checked={value !== null}
          onChange={event => onChange(event.target.checked ? { capacity: "1", recovery: "long", pinned: true } : null)}
        />
        Track uses
      </label>
      {value && (
        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <label htmlFor={capacityId}>Uses</label>
            <input
              id={capacityId}
              type="number"
              inputMode="numeric"
              min={1}
              max={PC_LIMITS.charges}
              step={1}
              value={value.capacity}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={event => onChange({ ...value, capacity: event.target.value })}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor={recoveryId}>Recovers on</label>
            <select
              id={recoveryId}
              value={value.recovery}
              onChange={event => onChange({ ...value, recovery: event.target.value as ResourceConfig["recovery"] })}
            >
              {RECOVERY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={value.pinned} onChange={event => onChange({ ...value, pinned: event.target.checked })} />
            Show on Play
          </label>
        </div>
      )}
      {error && <p id={errorId} className={styles.error}>{error}</p>}
    </fieldset>
  );
}
