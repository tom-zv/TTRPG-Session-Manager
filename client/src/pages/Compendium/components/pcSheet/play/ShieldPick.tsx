import { useState } from "react";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import { inventoryErrorMessage, useInventoryWriter } from "../gear/useInventoryWriter.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./ShieldPick.module.css";

/** The total with the shield and without it. A tap puts it on or away, as Equip does in Gear. */
export function ShieldPick({ shield }: { shield: NonNullable<StatCard["shield"]> }) {
  const { inventoryEdit } = usePcSheetAdapter();
  const [error, setError] = useState<string>();
  const { items, writer } = useInventoryWriter(inventoryEdit, () => undefined);
  const equipped = items.find(row => row.rowId === shield.rowId)?.equipped === true;
  const choose = async (next: boolean) => {
    if (next === equipped) return;
    setError(undefined);
    try {
      await writer?.update(rows => rows.map(row => row.rowId === shield.rowId ? { ...row, equipped: next } : row));
    } catch (cause) {
      setError(inventoryErrorMessage(cause));
    }
  };
  const option = (on: boolean) => (
    <button type="button" aria-pressed={equipped === on} disabled={!writer || writer.pending} onClick={() => void choose(on)}>
      <b>{on ? shield.with : shield.without}</b> {on ? "with shield" : "without"}
    </button>
  );
  return (
    <div>
      <div className={styles.pick} role="group" aria-label="Shield">{option(true)}{option(false)}</div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
