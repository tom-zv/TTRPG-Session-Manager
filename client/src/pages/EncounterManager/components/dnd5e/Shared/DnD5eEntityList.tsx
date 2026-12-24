import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { useOrderedEntities } from "../../../hooks/dnd5e/useOrderedEntities.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot, isExtraTurn, slotEntered, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { LinkedTurn } from "./LinkedTurn.js";
import { ScoreButton } from "./ScoreEditor.js";
import { shownScore } from "./turnText.js";
import { useGraveMove } from "./graveMove.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { DnD5eEntityRow } from "./DnD5eEntityRow/DnD5eEntityRow.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { GroupRow, rosterSlots, type RosterContext } from "./GroupRow.js";
import type { SlotId, TurnGroup, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { useTurnReview } from "./Menus/useTurnReview.js";
import { ReactionUpdates } from "../../../api/dnd5e/encounters/query/useReactions.js";
import { NamedReactionsContext, type NamedReactionsBoard } from "./Reactions/NamedReactions.js";
import styles from "./DnD5eEntityList.module.css";

type EntityListProps = {
  playerActiveIds?: readonly number[];
  playerRows?: (node: HTMLDivElement | null) => void;
  entities: DnD5eEntity[];
  targets?: CombatTargets;
  nominateSource?: (id: number) => void;
  groups?: TurnGroup[];
  rosterVersion?: number;
  /** The GM's scores stay in place while the board cannot be changed, so an open editor keeps its draft. */
  scoresHeld?: boolean;
  initiativeOrder: number[];
  /** The board behind these rows, for second turns, the acting position and live score edits. */
  encounter?: DnD5eEncounter;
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
  /** Opens this combatant's reader, whatever is pinned. It then shows its reactions by itself. */
  onOpenReactions?: (instanceId: number) => void;
  /** Whether that reader can be opened now. Defaults to every one. */
  canOpenReactions?: (instanceId: number) => boolean;
  /** False while the board is kept behind another page. */
  boardActive?: boolean;
  isPinned?: boolean;
  onTogglePin?: () => void;
  topAdornment?: React.ReactNode;
  /** Rendered after the rows, inside the same scroll container (e.g. the grave). */
  bottomAdornment?: React.ReactNode;
};

/** A full row or group, or the link that stands for a second turn. */
type Line = { slot: ReturnType<typeof rosterSlots>[number]; index: number } | { turn: TurnSlot; member: DnD5eEntity };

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
  scoresHeld = false,
  initiativeOrder,
  encounter,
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
  onOpenReactions,
  canOpenReactions,
  boardActive = true,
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
  const moveToGrave = useGraveMove();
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
  const board = React.useMemo(() => mode === "live" && encounter
    ? rosterState({ ...encounter, entityStates: encounter.entities }) : undefined, [mode, encounter]);
  const acting = board && currentSlot(board);
  // Second turns stand between the rows at their own place in the order. A member's row is never repeated.
  const lines = React.useMemo((): Line[] => {
    const full: Line[] = slots.map((slot, index) => ({ slot, index }));
    if (!board?.roster.extraTurns?.length) return full;
    const visible = new Map(orderedEntities.map(member => [member.instanceId, member]));
    const placed = turnSlots(board).flatMap((turn): Line[] => {
      if (!isExtraTurn(turn.id)) return full.filter(line => "slot" in line && line.slot.members.some(member => turn.memberIds.includes(member.instanceId)));
      const member = visible.get(turn.memberIds[0]);
      return member ? [{ turn, member }] : [];
    });
    return [...placed, ...full.filter(line => !placed.includes(line))];
  }, [slots, board, orderedEntities]);
  const editable = canMutate && rosterVersion !== undefined;
  const scoreOf = (slotId: SlotId, member?: DnD5eEntity) => encounter?.phase === "running" && mode === "live" && (editable || scoresHeld)
    ? <ScoreButton encounter={encounter} slotId={slotId} member={member} actions={actions} held={!editable} /> : undefined;
  const { share, dialog } = useTurnReview({ encounter: rosterVersion !== undefined || scoresHeld ? encounter : undefined, actions, held: !editable,
    rowOf: id => rowsRef.current?.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"] [data-roster-target], [data-roster-target="${id}"]`) });
  const locate = useCallback((id: number) => {
    const row = rowsRef.current?.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
    (row?.querySelector<HTMLElement>("[data-roster-target]") ?? row)?.focus({ preventScroll: true });
  }, []);

  const { id: encounterId, campaignId } = encounter ?? {};
  const running = mode === "live" && encounter?.phase === "running";
  const drafting = !!targets?.draft;
  const reactions = React.useMemo((): NamedReactionsBoard | undefined => running && encounterId !== undefined && campaignId !== undefined
    ? { encounterId, campaignId, gm: gmView, open: onOpenReactions, canOpen: canOpenReactions, drafting, away: !boardActive } : undefined,
  [running, encounterId, campaignId, gmView, onOpenReactions, canOpenReactions, drafting, boardActive]);

  return (
    <NamedReactionsContext.Provider value={reactions}>
    {reactions && <ReactionUpdates />}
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
          {lines.map(line => {
            if ("turn" in line) {
              const { turn, member } = line;
              const score = scoreOf(turn.id, member);
              return <LinkedTurn key={turn.id} slotId={turn.id} member={member} gm={gmView} active={acting?.id === turn.id}
                scoreText={shownScore(slotEntered(board!, turn) ? turn.initiative : null)} locate={locate}
                score={score && <span inert={!!targets?.draft}>{score}</span>} />;
            }
            const { slot, index } = line;
            // During a second turn the link is the acting position, and the full row is not.
            const second = !!acting && isExtraTurn(acting.id);
            const active = !second && currentTurn !== undefined && slot.members.some(member => member.instanceId === initiativeOrder[currentTurn]);
            const roster: RosterContext | undefined = editable
              ? { version: rosterVersion, slots, index, encounter, share } : undefined;
            const renderRow = (entity: DnD5eEntity, select = onSelectEntity) => (
              <DnD5eEntityRow
                key={entity.instanceId}
                targets={targets}
                entity={entity}
                isActive={playerActiveIds ? !second && playerActiveIds.includes(entity.instanceId) : active}
                roster={roster}
                score={scoreOf(slot.group ? `group:${slot.group.id}` : `actor:${entity.instanceId}`, entity)}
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
            // The last member of a group is a row of its own. Its score still belongs to the stored position.
            return slot.group && slot.group.memberIds.length > 1
              ? <GroupRow key={`group:${slot.group.id}`} group={slot.group} members={slot.members}
                  targets={targets} active={active} selectedId={selectedEntityId}
                  onSelect={onSelectEntity} renderRow={renderRow} score={scoreOf(`group:${slot.group.id}`)}
                  onMoveToGrave={gmView && canMutate && mode === "live" && !readOnly ? moveToGrave : undefined}
                  onMarkReaction={gmView && mode === "live" && !readOnly ? (id, used) => actions.combat.setReactionUsed(id, used) : undefined}
                  hpControls={gmView && canMutate && mode === "live" && !readOnly}
                  menus={gmView && canMutate && roster ? { actions, roster } : undefined} />
              : renderRow(slot.members[0]);
          })}
          {bottomAdornment}
        </div>
      )}
      {dialog}
    </div>
    </NamedReactionsContext.Provider>
  );
};

DnD5eEntityListComponent.displayName = "DnD5eEntityList";

export const DnD5eEntityList = React.memo(DnD5eEntityListComponent);
