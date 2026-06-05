import { MdSort } from "react-icons/md";
import styles from "./Browser.module.css";

type SortOption<Value extends string> = {
  value: Value;
  /** What the closed select shows, e.g. "CR ↑". */
  label: string;
  /** Read out and shown as the tooltip, e.g. "CR, low to high". */
  description: string;
};

type SortSelectProps<Value extends string> = {
  /** E.g. "Sort entities". */
  label: string;
  value: Value;
  options: readonly SortOption<Value>[];
  onChange: (value: Value) => void;
};

/** A browser's sort select: a sort icon in front, so the options can be short. */
export const SortSelect = <Value extends string>({ label, value, options, onChange }: SortSelectProps<Value>) => (
  <span className={styles.sortField}>
    <MdSort className={styles.sortIcon} aria-hidden="true" />
    <select
      className={styles.select}
      aria-label={label}
      title={options.find(option => option.value === value)?.description}
      value={value}
      onChange={event => {
        const next = options.find(option => option.value === event.target.value);
        if (next) onChange(next.value);
      }}
    >
      {options.map(option => (
        <option key={option.value} value={option.value} aria-label={option.description}>{option.label}</option>
      ))}
    </select>
  </span>
);
