import { CreatureMark } from "./CreatureMark.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import React, { useCallback } from "react";
import { GraveIcon } from "../toolIcons.js";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { getVitalStatus } from "./vitalStatus.js";
import { EntityVitalBadge } from "./EntityVitalBadge.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { EntityHpStats } from "./EntityHpStats.js";
import { DeathSaveTracker } from "./DeathSaveTracker.js";
import { RowSelectionMarker } from "./RowSelectionMarker.js";
import { isFromNestedControl } from "./rowEvents.js";
import styles from "./DnD5eEntityRow.module.css";

type GraveEntityRowProps = {
  entity: DnD5eEntity;
  hpDisplay: HpDisplay;
  isSelected?: boolean;
  isPinned?: boolean;
  onTogglePin?: () => void;
  onSelect?: (entityId: number) => void;
};

const noop = () => {};

/** An entity row as it appears in the grave: muted, out of initiative, read-only. */
const GraveEntityRowComponent: React.FC<GraveEntityRowProps> = ({
  entity,
  hpDisplay,
  isSelected = false,
  isPinned,
  onTogglePin,
  onSelect,
}) => {
  const entityName = entity.displayName ?? entity.name;
  const status = hpDisplay === "exact" ? getVitalStatus(entity) : null;
  const showDeathSaves = (status === "dying" || status === "dead") &&
    (entity.deathSaveSuccesses > 0 || entity.deathSaveFailures > 0);

  const handleSelectRow = useCallback(() => {
    onSelect?.(entity.instanceId);
  }, [onSelect, entity.instanceId]);

  return (
    <div
      className={`${styles.entityRow} ${styles.graveRow}${isSelected ? ` ${styles.selected}` : ""}`}
      data-entity-instance-id={entity.instanceId}
      onClick={(event) => {
        if (!isFromNestedControl(event)) handleSelectRow();
      }}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      aria-label={`${entityName}, in the grave`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleSelectRow();
        }
      }}
    >
      <div className={`${styles.initiativeTab} ${styles.graveTab}`} aria-hidden="true">
        {entity.identity ? <CreatureMark iconKey={playerIconKey(entity)} /> : <GraveIcon />}
      </div>

      <div className={styles.entityRowTop}>
        <div className={styles.entityIdentity}>
          <h3 className={styles.entityName}>{entityName}</h3>
          {/* A player's board says it only of PCs, so its absence never marks a disguise. */}
          {(!entity.identity || entity.role === "pc") && <span className={styles.entityType}>{entity.role}</span>}
        </div>
      </div>

      <div className={styles.entityRowContent}>
        <EntityHpStats
          entity={entity}
          mode="live"
          canMutate={false}
          hpDisplay={hpDisplay}
          onMaxHpChange={noop}
          onCurrentHpChange={noop}
        />
        {status === "stable" && <EntityVitalBadge status={status} />}
        {showDeathSaves && (
          <DeathSaveTracker
            card={entity.rolls?.death}
            entityName={entityName}
            successes={entity.deathSaveSuccesses}
            failures={entity.deathSaveFailures}
          />
        )}
      </div>

      {isSelected && <RowSelectionMarker isActive={false} isPinned={isPinned} onTogglePin={onTogglePin} />}
    </div>
  );
};

export const GraveEntityRow = React.memo(GraveEntityRowComponent);
