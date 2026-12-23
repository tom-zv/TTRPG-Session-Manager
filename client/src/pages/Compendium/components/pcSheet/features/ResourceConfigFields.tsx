import { useId } from "react";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { UNLIMITED_USES } from "../play/counterText.js";
import type { ResourceConfig } from "./buildChanges.js";
import styles from "./FeaturesTab.module.css";

/** The form's draft: `null` means the feature tracks no uses. Capacity stays text until valid. */
export type ResourceDraft = { capacity: string; recovery: ResourceConfig["recovery"]; scaled?: true } | null;

export const draftFromConfig = (config: ResourceConfig | undefined): ResourceDraft =>
  config ? { capacity: String(config.capacity), recovery: config.recovery, ...(config.scaled ? { scaled: true as const } : {}) } : null;

/** A scaled pool's rule and its maximum now, shown read-only (design §5 `scaling`). `waiting`: it has no number yet. */
export type ResourceScaling = { text: string; capacity: number; unlimited?: true; waiting?: true };

/** The config, `undefined` for no uses, or an error message for an invalid capacity. */
export function resourceFromDraft(draft: ResourceDraft): ResourceConfig | undefined | { error: string } {
  if (!draft) return undefined;
  if (draft.scaled) return { capacity: Number(draft.capacity) || 0, recovery: draft.recovery, scaled: true };
  const capacity = Number(draft.capacity);
  if (draft.capacity.trim() === "" || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > PC_LIMITS.charges) {
    return { error: `Uses must be a whole number from 1 to ${PC_LIMITS.charges}.` };
  }
  return { capacity, recovery: draft.recovery };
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
  /** Present for a pool whose maximum follows a rule: shown read-only until "Make manual". */
  scaling?: ResourceScaling;
};

/** Optional limited uses for a feature: capacity and recovery. */
export function ResourceConfigFields({ value, onChange, error, disabled, scaling }: ResourceConfigFieldsProps) {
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
          onChange={event => onChange(event.target.checked ? { capacity: "1", recovery: "long" } : null)}
        />
        Track uses
      </label>
      {value && (
        <div className={styles.fieldRow}>
          {value.scaled && scaling ? (
            <div className={styles.field}>
              <span>Uses</span>
              <span>{!scaling.waiting && `${scaling.unlimited ? UNLIMITED_USES : scaling.capacity} · `}{scaling.text}</span>
              <Button size="sm" variant="ghost" onClick={() => onChange({ capacity: String(Math.max(1, scaling.capacity)), recovery: value.recovery })}>
                Make manual
              </Button>
            </div>
          ) : (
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
          )}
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
        </div>
      )}
      {error && <p id={errorId} className={styles.error}>{error}</p>}
    </fieldset>
  );
}
