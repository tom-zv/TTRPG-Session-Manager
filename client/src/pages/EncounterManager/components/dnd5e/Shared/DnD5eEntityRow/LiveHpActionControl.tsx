import React, { useState } from "react";
import { GiCrocSword, GiHealthIncrease } from "react-icons/gi";
import { parseAmount } from "../amount.js";
import { AmountField } from "../AmountField.js";
import styles from "./LiveHpActionControl.module.css";

type LiveHpActionControlProps = {
  entityName: string;
  disabled: boolean;
  onTarget?: (action: "damage" | "heal", input: string, accepted: () => void) => void;
  onDamage: (amount: number) => Promise<boolean>;
  onHeal: (amount: number) => Promise<boolean>;
};

export const LiveHpActionControl: React.FC<LiveHpActionControlProps> = props => {
  const { entityName, disabled } = props;
  const [input, setInput] = useState("5");
  const [pending, setPending] = useState(false);
  const amount = parseAmount(input);
  const isActionDisabled = disabled || pending || amount === null;

  // Keep the opener focusable after the target bar clears a successful amount.
  const keepFocus = props.onTarget !== undefined && !disabled && !input;

  async function apply(action: "damage" | "heal") {
    if (isActionDisabled) return;
    const clear = () => setInput("");
    if (props.onTarget !== undefined) {
      props.onTarget(action, input, clear);
      return;
    }
    setPending(true);
    try {
      const send = action === "damage" ? props.onDamage : props.onHeal;
      if (await send(amount)) clear();
    } finally {
      setPending(false);
    }
  }

  return (
    <div className={styles.hpQuickActions} role="group" aria-label={`Quick HP actions for ${entityName}`}
      onKeyDownCapture={event => {
        // A batch can return focus here before the initiating key is released.
        if (event.key === "Enter" && event.repeat) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <AmountField inline amount={amount} value={input} className={styles.hpAmountInput}
        aria-label="HP amount" readOnly={pending} placeholder="HP"
        title="Enter to damage, Shift+Enter to heal. Use +, -, * or /."
        onFocus={event => event.currentTarget.select()}
        onClick={event => event.stopPropagation()}
        onChange={event => setInput(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key !== "Escape" && event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.blur();
          else void apply(event.shiftKey ? "heal" : "damage");
        }} />
      <div className={styles.hpActionButtons}>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.damageButton}`}
          onClick={event => { event.stopPropagation(); void apply("damage"); }}
          disabled={isActionDisabled && !keepFocus}
          aria-disabled={keepFocus || undefined}
          title={`Deal damage to ${entityName}`}
          aria-label={`Deal damage to ${entityName}`}
        >
          <GiCrocSword />
        </button>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.healButton}`}
          onClick={event => { event.stopPropagation(); void apply("heal"); }}
          disabled={isActionDisabled && !keepFocus}
          aria-disabled={keepFocus || undefined}
          title={`Heal ${entityName}`}
          aria-label={`Heal ${entityName}`}
        >
          <GiHealthIncrease />
        </button>
      </div>
    </div>
  );
};
