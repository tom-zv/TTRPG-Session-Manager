import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { useOrderedEntities } from "../../../hooks/dnd5e/useOrderedEntities.js";
import React, { useCallback } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { DnD5eEntityRow } from "./DnD5eEntityRow/DnD5eEntityRow.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { GroupRow, rosterSlots, type RosterContext } from "./GroupRow.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import styles from "./DnD5eEntityList.module.css";

type EntityListProps = {
  entities: DnD5eEntity[];
  targets?: CombatTargets;
  groups?: TurnGroup[];
  rosterVersion?: number;
  initiativeOrder: number[];
  currentTurn?: number;
  mode: "edit" | "live";
  actions: DnD5eEncounterActions;
  canMutate?: boolean;
  /** Whether the viewer may run this entity. Defaults to `canMutate` for every entity. */
  canControlEntity?: (entity: DnD5eEntity) => boolean;
  /** Whether the viewer may damage or heal this entity. Defaults to `canControlEntity`. */
  canAdjustHpOf?: (entity: DnD5eEntity) => boolean;
  /** How much of an entity's HP the viewer is shown. Defaults to exact numbers. */
  hpDisplayFor?: (entity: DnD5eEntity) => HpDisplay;
  /** A board that only follows the fight: rows show no HP actions at all. */
  readOnly?: boolean;
  actionSource: CombatEventSource;
  guardedDamageTargetId?: number;
  selectedEntityId?: number;
  onSelectEntity?: (entityId: number) => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  topAdornment?: React.ReactNode;
  /** Rendered after the rows, inside the same scroll container (e.g. the grave). */
  bottomAdornment?: React.ReactNode;
};

const DnD5eEntityListComponent: React.FC<EntityListProps> = ({
  entities,
  targets: boardTargets,
  groups,
  rosterVersion,
  initiativeOrder,
  currentTurn,
  mode,
  actions,
  canMutate = true,
  canControlEntity,
  canAdjustHpOf,
  hpDisplayFor,
  readOnly = false,
  actionSource,
  guardedDamageTargetId,
  selectedEntityId,
  onSelectEntity,
  isPinned,
  onTogglePin,
  topAdornment,
  bottomAdornment,
}) => {
  const handleRemove = useCallback(
    (id: number) => {
      actions.global.removeEntity(id);
    },
    [actions]
  );

  const orderedEntities = useOrderedEntities(entities, initiativeOrder);

  // The ended GM board still edits temporary HP, but has no persistent selection.
  const targets = boardTargets?.phase === "ended" && !boardTargets.draft ? undefined : boardTargets;
  const slots = React.useMemo(() => rosterSlots(orderedEntities, canMutate ? groups : undefined),
    [orderedEntities, canMutate, groups]);

  return (
    <div className={styles.entityList}>
      {topAdornment && <div className={styles.entityListTopAdornment}>{topAdornment}</div>}
      {orderedEntities.length === 0 && !bottomAdornment ? (
        <p>{entities.length ? "No entities remain in initiative." : "No entities in this encounter yet."}</p>
      ) : (
        <div className={styles.entityRows}>
          {orderedEntities.length === 0 && (
            <p className={styles.emptyMessage}>
              {entities.length ? "No entities remain in initiative." : "No entities in this encounter yet."}
            </p>
          )}
          {slots.map((slot, index) => {
            const active = currentTurn !== undefined && slot.members.some(member => member.instanceId === initiativeOrder[currentTurn]);
            const roster: RosterContext | undefined = canMutate && rosterVersion !== undefined
              ? { version: rosterVersion, slots, index } : undefined;
            const renderRow = (entity: DnD5eEntity, select = onSelectEntity) => (
              <DnD5eEntityRow
                key={entity.instanceId}
                targets={targets}
                tempEditor={boardTargets}
                entity={entity}
                isActive={active}
                roster={roster}
                isSelected={entity.instanceId === selectedEntityId}
                mode={mode}
                actions={actions}
                onRemove={handleRemove}
                canMutate={canMutate}
                canControl={canControlEntity ? canControlEntity(entity) : canMutate}
                canAdjustHp={canAdjustHpOf?.(entity)}
                hpDisplay={hpDisplayFor?.(entity)}
                readOnly={readOnly}
                actionSource={actionSource}
                guardSelfDamage={entity.instanceId === guardedDamageTargetId}
                onSelect={select}
                isPinned={entity.instanceId === selectedEntityId ? isPinned : undefined}
                onTogglePin={entity.instanceId === selectedEntityId ? onTogglePin : undefined}
              />
            );
            return slot.group
              ? <GroupRow key={`group:${slot.group.id}`} group={slot.group} members={slot.members}
                  targets={targets} active={active} selectedId={selectedEntityId} pinned={isPinned}
                  onSelect={onSelectEntity} renderRow={renderRow} />
              : renderRow(slot.members[0]);
          })}
          {bottomAdornment}
        </div>
      )}
    </div>
  );
};

DnD5eEntityListComponent.displayName = "DnD5eEntityList";

export const DnD5eEntityList = React.memo(DnD5eEntityListComponent);
