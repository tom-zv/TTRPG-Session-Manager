import React from "react";
import styles from "./LiveHpActionControl.module.css";

type LiveHpActionControlProps = {
  entityName: string;
  disabled: boolean;
  /** Opens the reviewed editor, which takes the amount. Absent while the GM cannot edit. */
  onTarget?: (action: "damage" | "heal") => void;
};

export const LiveHpActionControl: React.FC<LiveHpActionControlProps> = ({ entityName, disabled, onTarget }) => {
  const isActionDisabled = disabled || !onTarget;

  return (
    <div className={styles.hpQuickActions} role="group" aria-label={`Quick HP actions for ${entityName}`}
      onKeyDownCapture={event => {
        // A batch can return focus here before the initiating key is released.
        if (event.key === "Enter" && event.repeat) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <div className={styles.hpActionButtons}>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.damageButton}`}
          onClick={event => { event.stopPropagation(); onTarget?.("damage"); }}
          disabled={isActionDisabled}
          title={`Deal damage to ${entityName}`}
          aria-label={`Deal damage to ${entityName}`}
        >
          −
        </button>
        <button
          type="button"
          className={`${styles.hpActionButton} ${styles.healButton}`}
          onClick={event => { event.stopPropagation(); onTarget?.("heal"); }}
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
