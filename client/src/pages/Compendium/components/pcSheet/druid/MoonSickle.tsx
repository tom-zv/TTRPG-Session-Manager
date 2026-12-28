import { useState } from "react";
import { usePcSheetAdapter } from "../adapter.js";
import { Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

/** The printed +1 to +3 is class-specific. The optional healing die works with any healing spell. */
export function MoonSickle() {
  const { sheet, inGrave } = usePcSheetAdapter();
  const active = sheet.calculated.itemModifiers.find(modifier => modifier.castingItem === "sickle");
  if (!active || inGrave) return null;
  return <SickleHealing key={active.rowId} />;
}

function SickleHealing() {
  const [die, setDie] = useState<number>();
  const [healing, setHealing] = useState("");
  const amount = Number(healing);
  return (
    <section className={styles.strip} aria-label="Moon Sickle">
      <div className={styles.row}>
        <Roll name="Moon Sickle healing" dice="1d4" onRoll={setDie} />
        <small>Optional when you cast a spell that restores HP, from any class.</small>
      </div>
      {die !== undefined && <div className={styles.row}>
        <label className={styles.field}>Spell healing before the bonus
          <input type="number" min="0" inputMode="numeric" value={healing} onChange={event => setHealing(event.target.value)} />
        </label>
        <output className={styles.count}>{healing && Number.isSafeInteger(amount) && amount >= 0
          ? `${amount} + ${die} = ${amount + die} HP` : `+${die} HP`}</output>
      </div>}
    </section>
  );
}
