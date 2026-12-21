import { GiTombstone } from "react-icons/gi";
import styles from "./GraveSlot.module.css";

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
  return (
    <span className={`${styles.slot} ${tile ? styles.tile : ""}`} data-grave-slot>
      {offered && (
        <button type="button" className={styles.button} title="Move to Grave" aria-label={`Move ${entityName} to the grave`}
          onClick={event => { event.stopPropagation(); onMove(); }}>
          <GiTombstone aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
