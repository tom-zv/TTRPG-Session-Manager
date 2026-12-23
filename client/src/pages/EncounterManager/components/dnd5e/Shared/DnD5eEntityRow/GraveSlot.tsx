import styles from "./GraveSlot.module.css";
import { useBoardHeld } from "../BoardHold.js";
import { preventRepeatedEnter } from "../HpEditor.js";

type Props = {
  entityName: string;
  /** The member is Down or Dead, so the move is offered. Otherwise the space stays empty. */
  offered: boolean;
  onMove: () => void;
  /** Tiles reserve 24px, rows 30px. */
  tile?: boolean;
};

/** A reserved space beside the menu. It keeps its size whether or not the button is shown, so nothing beside it moves. */
export function GraveSlot({ entityName, offered, onMove, tile }: Props) {
  const held = useBoardHeld();
  return (
    <span className={`${styles.slot} ${tile ? styles.tile : ""}`} data-grave-slot>
      {offered && (
        <button type="button" className={styles.button} disabled={held} title="Move to Grave" aria-label={`Move ${entityName} to the grave`}
          onKeyDown={preventRepeatedEnter}
          onClick={event => {
            event.stopPropagation();
            // The second press of a double-click can land on the row that took the place of the first.
            if (event.detail < 2) onMove();
          }}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M5 19V9a7 7 0 0 1 14 0v10M2 20h20M9 10h6m-3-3v7" />
          </svg>
        </button>
      )}
    </span>
  );
}
