import { useState } from "react";
import { FiMinus, FiPlus } from "react-icons/fi";
import styles from "./Picker.module.css";

interface Props {
  /** What is counted, for the names of the controls. */
  name: string;
  value: number;
  max: number;
  disabled?: boolean;
  /** Out of the tab order while its row is not the current one. */
  quiet?: boolean;
  change: (value: number) => void;
}

/** Minus takes the last copy off, and the number can be typed. A number out of range stays marked until it is left. */
export function Quantity({ name, value, max, disabled, quiet, change }: Props) {
  const [text, setText] = useState<string>();
  const tabIndex = quiet ? -1 : undefined;
  const plus = <button type="button" tabIndex={tabIndex} aria-label={`${value ? "Add one" : "Pick one"} ${name}`} title={value ? "Add one" : "Pick one"}
    disabled={disabled || value >= max} onClick={() => change(value + 1)}><FiPlus aria-hidden="true" /></button>;
  if (!value) return <span className={styles.qty}>{plus}</span>;
  const valid = (typed: string) => /^[1-9]\d*$/.test(typed) && Number(typed) <= max;
  return <span className={styles.qty}>
    <button type="button" tabIndex={tabIndex} aria-label={`Remove one ${name}`} title="Remove one" disabled={disabled} onClick={() => change(value - 1)}>
      <FiMinus aria-hidden="true" /></button>
    <input inputMode="numeric" autoComplete="off" tabIndex={tabIndex} aria-label={`Quantity for ${name}`} title={`1 to ${max}`} disabled={disabled}
      value={text ?? value} aria-invalid={text !== undefined && !valid(text) || undefined}
      onFocus={event => event.currentTarget.select()} onBlur={() => setText(undefined)}
      onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
      onChange={event => {
        const typed = event.target.value;
        setText(typed);
        if (valid(typed)) change(Number(typed));
      }} />
    {plus}
  </span>;
}
