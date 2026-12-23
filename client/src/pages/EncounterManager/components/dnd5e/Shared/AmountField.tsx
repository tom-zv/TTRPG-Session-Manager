import type { ComponentProps } from "react";
import styles from "./DnD5eEntityRow/LiveHpActionControl.module.css";

type Props = ComponentProps<"input"> & {
  value: string;
  amount: number | null;
  inline?: boolean;
  /** Shows the result of an expression only, not a plain number again. */
  brief?: boolean;
};

export function AmountField({ amount, inline, brief, ...props }: Props) {
  const invalid = !!props.value && amount === null;
  return (
    <span className={inline ? styles.inlineAmount : styles.hpAmountWrapper}>
      <input type="text" autoComplete="off" aria-invalid={invalid || undefined}
        title="Use whole numbers, +, -, *, / and parentheses" {...props} />
      {props.value && !(brief && props.value.trim() === String(amount)) && <span role="status" className={styles.preview}>
        {invalid ? "Invalid" : `= ${amount}`}
      </span>}
    </span>
  );
}
