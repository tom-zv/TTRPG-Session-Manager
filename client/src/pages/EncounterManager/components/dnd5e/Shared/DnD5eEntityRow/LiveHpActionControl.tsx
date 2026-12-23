import React, { useState } from "react";
import { parseAmount } from "../amount.js";
import { AmountField } from "../AmountField.js";
import styles from "./LiveHpActionControl.module.css";
import { useBoardHeld } from "../BoardHold.js";

type LiveHpActionControlProps = {
  entityName: string;
  disabled: boolean;
  onTarget?: (action: "damage" | "heal", input: string, accepted: () => void) => void;
  onDamage: (amount: number) => Promise<boolean>;
  onHeal: (amount: number) => Promise<boolean>;
};

export const LiveHpActionControl: React.FC<LiveHpActionControlProps> = props => {
  const { entityName, disabled } = props;
  const [input, setInput] = useState(props.onTarget ? "" : "5");
  const [pending, setPending] = useState(false);
  // With the board's targets these only open the reviewed editor, which waits by itself.
  const held = useBoardHeld() && !props.onTarget;
  const amount = parseAmount(input);
  const isActionDisabled = disabled || held || pending || (amount === null && (!props.onTarget || !!input));

  async function apply(action: "damage" | "heal") {
    if (isActionDisabled) return;
    const clear = () => setInput("");
    if (props.onTarget !== undefined) {
      props.onTarget(action, input, clear);
      return;
    }
    setPending(true);
    try {
      if (amount === null) return;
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
      {/* The board's rows have no permanent amount field: − and + open the reviewed editor, which takes the amount. */}
      {!props.onTarget && <AmountField inline amount={amount} value={input} className={styles.hpAmountInput}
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
        }} />}
      <div className={styles.hpActionButtons}>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.damageButton}`}
          onClick={event => { event.stopPropagation(); void apply("damage"); }}
          disabled={isActionDisabled}
          title={`Deal damage to ${entityName}`}
          aria-label={`Deal damage to ${entityName}`}
        >
          −
        </button>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.healButton}`}
          onClick={event => { event.stopPropagation(); void apply("heal"); }}
          disabled={isActionDisabled}
          title={`Heal ${entityName}`}
          aria-label={`Heal ${entityName}`}
        >
          +
        </button>
      </div>
    </div>
  );
};
