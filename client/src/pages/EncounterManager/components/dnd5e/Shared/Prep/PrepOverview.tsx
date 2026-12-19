import { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { Reserves, type PlacementProps } from "../../LiveEncounter/Console/Reserves.js";
import { Budget } from "./Budget.js";
import styles from "./Prep.module.css";

export function PrepOverview({ encounter, userId, apply, unanswered }: PlacementProps & { userId: number }) {
  const [open, setOpen] = useState(false);
  const members = encounter.entities.filter(m => !m.inGrave);
  const waiting = members.filter(m => m.inReserve).length;
  return <>
    <Button onClick={() => setOpen(true)}>Budget &amp; reserves · {waiting}</Button>
    {open && <Dialog isOpen title="Encounter composition" onClose={() => setOpen(false)}>
      <div className={styles.stack}>
        <strong>{members.length - waiting} active · {waiting} in reserve · {members.filter(m => m.hidden).length} hidden</strong>
        <Budget encounter={encounter} userId={userId} />
        <Reserves encounter={encounter} apply={apply} unanswered={unanswered} />
      </div>
    </Dialog>}
  </>;
}
