import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { AddedPc } from "./partyAdditions.js";
import styles from "./PrepWorkspace.module.css";
import { useBoardHeld } from "../BoardHold.js";

interface Props {
  review: AddedPc[];
  attribution: "exact" | "unknown" | undefined;
  actions: DnD5eEncounterActions;
  disabled: boolean;
}

/**
 * Setup has no Undo history, so the latest party addition can be taken back here. It lists only the
 * copies that action brought, never the PCs that were there before, and never the campaign party.
 * An edited copy needs its own yes, and without a record every PC is the GM's explicit choice.
 */
export function RemoveAddedPcs({ review, attribution, actions, disabled }: Props) {
  const held = useBoardHeld();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number[]>();
  if (!attribution || !review.length) return null;
  const exact = attribution === "exact";
  const needsReview = !exact || review.some(pc => pc.edited.length > 0);
  const defaults = exact ? review.filter(pc => !pc.edited.length).map(pc => pc.instanceId) : [];
  const chosen = picked ?? defaults;
  // A fellow addition shares the turn too unless it is leaving with this copy.
  const dependents = (pc: AddedPc) => pc.dependents.filter(other => !chosen.includes(other.instanceId));
  const close = () => { setOpen(false); setPicked(undefined); };
  return <>
    <Button size="sm" disabled={disabled || held} onClick={() => setOpen(true)}>{exact ? "Remove added PCs" : "Remove PCs…"}</Button>
    {open && <Dialog isOpen title={exact ? "Remove added PCs" : "Choose PCs to remove"} onClose={close}>
      <div className={styles.removal}>
        <p>{exact
          ? "These copies came from the latest party addition. Players and the campaign party are not changed."
          : "This page cannot tell which PCs the latest addition brought. Choose each copy to remove."}</p>
        {review.map(pc => <label key={pc.instanceId}>
          <input type="checkbox" checked={chosen.includes(pc.instanceId)}
            onChange={event => setPicked(event.target.checked ? [...chosen, pc.instanceId] : chosen.filter(id => id !== pc.instanceId))} />
          {" "}{pc.name}
          {pc.edited.length > 0 && <small> · Edited after adding: {pc.edited.join(", ")}</small>}
          {dependents(pc).length > 0 && <small> · Shares a turn with {dependents(pc).map(other => other.name).join(", ")}</small>}
        </label>)}
        {!needsReview && <small>None of them has been edited.</small>}
        <div className={styles.row}>
          <Button onClick={close}>Cancel</Button>
          <Button variant="danger" disabled={held || !chosen.length} onClick={() => {
            for (const id of chosen) actions.global.removeEntity(id);
            close();
          }}>Remove {chosen.length || ""} selected</Button>
        </div>
      </div>
    </Dialog>}
  </>;
}
