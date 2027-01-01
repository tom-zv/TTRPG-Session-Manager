import { useState } from "react";
import { STAT_CHANGE_LIMITS } from "shared/domain/dnd5e/statChange.js";
import { Button } from "src/components/Button/Button.js";
import { parseAmount } from "../amount.js";
import { AmountField } from "../AmountField.js";
import styles from "./TypedArmor.module.css";

/** The GM's own Armor Class for this fight, in place of what is worked out. */
export function TypedArmor({ typed, onSet }: { typed?: number; onSet: (ac: number | null) => Promise<boolean> }) {
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const amount = parseAmount(input, true);
  const ac = amount !== null && amount <= STAT_CHANGE_LIMITS.base ? amount : null;
  const send = async (next: number | null) => {
    setPending(true);
    if (await onSet(next)) setInput("");
    setPending(false);
  };
  return (
    <form className={styles.form} onSubmit={event => {
      event.preventDefault();
      if (ac !== null && !pending) void send(ac);
    }}>
      <AmountField inline aria-label="Armor Class for this fight" placeholder="Set for this fight" value={input} amount={ac} onChange={event => setInput(event.target.value)} />
      <Button type="submit" size="sm" variant="secondary" disabled={ac === null || pending}>Set</Button>
      {typed !== undefined && <Button size="sm" variant="ghost" disabled={pending} onClick={() => void send(null)}>Use calculated</Button>}
    </form>
  );
}
