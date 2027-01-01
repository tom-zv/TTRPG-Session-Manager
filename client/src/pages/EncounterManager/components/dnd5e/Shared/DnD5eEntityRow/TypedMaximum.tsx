import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { parseAmount } from "../amount.js";
import { AmountField } from "../AmountField.js";
import styles from "./TypedArmor.module.css";

const LIMIT = 9999;

/** The GM changes a creature's own maximum in a fight, for what the app does not count, such as a Harm. It heals nobody. */
export function TypedMaximum({ goesHome, onSet }: { goesHome: boolean; onSet: (hp: number) => Promise<boolean> }) {
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const amount = parseAmount(input, true);
  const hp = amount !== null && amount >= 1 && amount <= LIMIT ? amount : null;
  return <>
    <form className={styles.form} onSubmit={async event => {
      event.preventDefault();
      if (hp === null || pending) return;
      setPending(true);
      if (await onSet(hp)) setInput("");
      setPending(false);
    }}>
      <AmountField inline aria-label="Own maximum Hit Points" placeholder="Set own maximum" value={input} amount={hp} onChange={event => setInput(event.target.value)} />
      <Button type="submit" size="sm" variant="secondary" disabled={hp === null || pending}>Set</Button>
    </form>
    {goesHome && <p className={styles.note}>Stays on their sheet after the fight.</p>}
  </>;
}
