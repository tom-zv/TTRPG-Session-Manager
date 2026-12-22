import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { useOrderedEntities } from "../../../hooks/dnd5e/useOrderedEntities.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { DnD5eEntityRow } from "./DnD5eEntityRow/DnD5eEntityRow.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { GroupRow, rosterSlots, type RosterContext } from "./GroupRow.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import styles from "./DnD5eEntityList.module.css";

type EntityListProps = {
  playerActiveIds?: readonly number[];
  playerRows?: (node: HTMLDivElement | null) => void;
  entities: DnD5eEntity[];
  targets?: CombatTargets;
  nominateSource?: (id: number) => void;
  groups?: TurnGroup[];
  rosterVersion?: number;
  initiativeOrder: number[];
  currentTurn?: number;
  mode: "edit" | "live";
  actions: DnD5eEncounterActions;
  gmView?: boolean;
  canMutate?: boolean;
  /** Whether the viewer may run this entity. Defaults to `canMutate` for every entity. */
  canControlEntity?: (entity: DnD5eEntity) => boolean;
  /** Whether the viewer may damage or heal this entity. Defaults to `canControlEntity`. */
  canAdjustHpOf?: (entity: DnD5eEntity) => boolean;
  /** How much of an entity's HP the viewer is shown. Defaults to exact numbers. */
  hpDisplayFor?: (entity: DnD5eEntity) => HpDisplay;
  /** A board that only follows the fight: rows show no HP actions at all. */
  readOnly?: boolean;
  watching?: boolean;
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

// Tiles can also have an expanded detail row. Count each visible instance once.
function visibleOrder(root: HTMLElement) {
  return [...new Set([...root.querySelectorAll<HTMLElement>("[data-roster-target]")]
    .map(control => Number(control.dataset.rosterTarget)))];
}

const DnD5eEntityListComponent: React.FC<EntityListProps> = ({
  entities,
  playerActiveIds,
  playerRows,
  targets: boardTargets,
  nominateSource,
  groups,
  rosterVersion,
  initiativeOrder,
  currentTurn,
  mode,
  actions,
  canMutate = true,
  gmView = canMutate,
  canControlEntity,
  canAdjustHpOf,
  hpDisplayFor,
  readOnly = false,
  watching = false,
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

  // A narrow pane gives the conditions two slots instead of four, so every control keeps its place.
  const rowsRef = useRef<HTMLDivElement>(null);
  const attachRows = useCallback((node: HTMLDivElement | null) => {
    rowsRef.current = node;
    playerRows?.(node);
  }, [playerRows]);
  const [slotsPerRow, setSlotsPerRow] = useState(4);
  const hasRows = orderedEntities.length > 0 || !!bottomAdornment;
  useEffect(() => {
    const element = rowsRef.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? Infinity;
      setSlotsPerRow(width > 0 && width <= 700 ? 2 : 4);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasRows]);

  const targets = readOnly ? undefined : boardTargets;
  const slots = React.useMemo(() => rosterSlots(orderedEntities, gmView ? groups : undefined),
    [orderedEntities, gmView, groups]);

  return (
    <div className={styles.entityList}>
      {topAdornment && <div className={styles.entityListTopAdornment}>{topAdornment}</div>}
      {orderedEntities.length === 0 && !bottomAdornment ? (
        <p>{entities.length ? "No entities remain in initiative." : "No entities in this encounter yet."}</p>
      ) : (
        <div className={styles.entityRows} ref={attachRows} data-player-rows={playerRows ? true : undefined}
          onClickCapture={event => {
            if (!targets || !canMutate || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
            const row = event.target.closest<HTMLElement>("[data-roster-member]");
            if (!row) return;
            const id = Number(row.dataset.rosterMember);
            const additive = event.ctrlKey || event.metaKey;
            if (!additive && !event.shiftKey && !event.altKey) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.altKey) {
              if (!targets.draft) nominateSource?.(id);
            } else targets.toggle(id, event.shiftKey, additive, visibleOrder(event.currentTarget));
          }}
          onKeyDown={event => {
            if (!targets || !canMutate || !(event.target instanceof HTMLElement) ||
              !event.target.hasAttribute("data-roster-target") || event.altKey) return;
            const id = Number(event.target.dataset.rosterTarget);
            if (event.key === " ") {
              event.preventDefault();
              if (!event.repeat) targets.toggle(id, event.shiftKey, event.ctrlKey || event.metaKey, visibleOrder(event.currentTarget));
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const order = visibleOrder(event.currentTarget);
              const next = order[order.indexOf(id) + (event.key === "ArrowDown" ? 1 : -1)];
              event.currentTarget.querySelector<HTMLElement>(`[data-roster-target="${next}"]`)?.focus();
            } else if (event.key === "Enter" && event.repeat) event.preventDefault();
          }}>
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
                tempEditor={targets}
                entity={entity}
                isActive={playerActiveIds?.includes(entity.instanceId) ?? active}
                roster={roster}
                isSelected={entity.instanceId === selectedEntityId}
                mode={mode}
                actions={actions}
                onRemove={handleRemove}
                gmView={gmView}
                canMutate={canMutate}
                canControl={canControlEntity ? canControlEntity(entity) : canMutate}
                canAdjustHp={canAdjustHpOf?.(entity)}
                hpDisplay={hpDisplayFor?.(entity)}
                readOnly={readOnly}
                watching={watching}
                actionSource={actionSource}
                guardSelfDamage={entity.instanceId === guardedDamageTargetId}
                conditionSlots={slotsPerRow}
                onSelect={select}
                isPinned={entity.instanceId === selectedEntityId ? isPinned : undefined}
                onTogglePin={entity.instanceId === selectedEntityId ? onTogglePin : undefined}
              />
            );
            return slot.group
              ? <GroupRow key={`group:${slot.group.id}`} group={slot.group} members={slot.members}
                  targets={targets} active={active} selectedId={selectedEntityId}
                  onSelect={onSelectEntity} renderRow={renderRow}
                  onMoveToGrave={gmView && canMutate && mode === "live" && !readOnly ? id => actions.combat.moveToGrave(id) : undefined}
                  onMarkReaction={gmView && mode === "live" && !readOnly ? (id, used) => actions.combat.setReactionUsed(id, used) : undefined}
                  hpControls={gmView && canMutate && mode === "live" && !readOnly}
                  menus={gmView && canMutate && roster ? { actions, roster } : undefined} />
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
