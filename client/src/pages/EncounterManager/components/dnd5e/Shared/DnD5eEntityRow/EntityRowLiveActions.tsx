import React from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { LiveHpActionControl } from "./LiveHpActionControl.js";
import styles from "./DnD5eEntityRow.module.css";

type EntityRowLiveActionsProps = {
  entity: DnD5eEntity;
  targets?: CombatTargets;
  /** May damage or heal this entity (the GM, or a player with a visible combatant of their own). */
  canAdjustHp: boolean;
};

export const EntityRowLiveActions: React.FC<EntityRowLiveActionsProps> = ({ entity, targets, canAdjustHp }) => (
  <div className={styles.entityActionsPrimary}>
    <LiveHpActionControl
      entityName={entity.displayName ?? entity.name}
      disabled={!canAdjustHp}
      onTarget={targets
        ? action => targets.begin(action, entity.instanceId, "", targets.seen)
        : undefined}
    />
  </div>
);
