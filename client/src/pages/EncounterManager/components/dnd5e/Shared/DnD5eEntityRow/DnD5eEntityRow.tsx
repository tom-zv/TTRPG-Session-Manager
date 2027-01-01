import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { EffectBoard } from "../Effects/useEffectPicker.js";
import { StatusBadges, statusEntries } from "../Effects/StatusBadges.js";
import type { SpendMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import React, { useCallback, useRef, useState } from "react";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { FiEyeOff } from "react-icons/fi";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { EditableField } from "src/components/FormControls/index.js";
import { leavesContextMenu } from "src/pages/Compendium/components/ActionMenu/contextMenu.js";
import { EntityHpStats } from "./EntityHpStats.js";
import { EntityRowLiveActions } from "./EntityRowLiveActions.js";
import { CombatantMenu } from "../Menus/CombatantMenu.js";
import { DeathSaveTracker } from "./DeathSaveTracker.js";
import { EntityVitalBadge } from "./EntityVitalBadge.js";
import { EntityReaction } from "../Reactions/NamedReactions.js";
import { InlineConfirm } from "./InlineConfirm.js";
import { RowSelectionMarker } from "./RowSelectionMarker.js";
import { CreatureMark } from "./CreatureMark.js";
import { GraveSlot } from "./GraveSlot.js";
import { getVitalStatus, isAwaitingBurial, VITAL_STATUS_LABEL } from "./vitalStatus.js";
import { isFromNestedControl } from "./rowEvents.js";
import { shownScore } from "../turnText.js";
import type { RosterContext } from "../GroupRow.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { TargetToggle } from "../TargetBar.js";
import targetStyles from "../TargetBar.module.css";
import styles from "./DnD5eEntityRow.module.css";
import { useBoardHeld } from "../BoardHold.js";
import { useGraveMove } from "../graveMove.js";

type DnD5eEntityRowProps = {
  entity: DnD5eEntity;
  roster?: RosterContext;
  /** The score of a turn in the running fight, with its editor. */
  score?: React.ReactNode;
  targets?: CombatTargets;
  isActive: boolean;
  isSelected?: boolean;
  mode: "edit" | "live";
  actions: DnD5eEncounterActions;
  onRemove: (entityId: number) => void;
  /** GM powers: change membership, maximum HP, the grave and template options. */
  canMutate?: boolean;
  gmView?: boolean;
  /** Run this entity. HP values and death saves additionally require exact HP. Defaults to `canMutate`. */
  canControl?: boolean;
  /** Damage or heal this entity. Defaults to `canControl`. */
  canAdjustHp?: boolean;
  /** How much of the HP this viewer is shown. */
  hpDisplay?: HpDisplay;
  /** A board that only follows the fight: no HP actions, not even disabled ones. */
  readOnly?: boolean;
  /** A player with no combatant in play follows the fight without marks. */
  watching?: boolean;
  actionSource: CombatEventSource;
  onSelect?: (entityId: number) => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  /** How many condition icons fit (the last becomes +N). */
  conditionSlots?: number;
};

const DnD5eEntityRowComponent: React.FC<DnD5eEntityRowProps> = ({
  entity,
  roster,
  score,
  targets,
  isActive,
  isSelected = false,
  mode,
  actions,
  onRemove,
  canMutate = true,
  gmView = canMutate,
  canControl = canMutate,
  canAdjustHp = canControl,
  hpDisplay = "exact",
  readOnly = false,
  watching = false,
  actionSource,
  onSelect,
  isPinned,
  onTogglePin,
  conditionSlots,
}) => {
  const moveToGrave = useGraveMove();
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [showSecondaryActions, setShowSecondaryActions] = useState(false);

  const handleRemoveClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setShowRemoveConfirm(true);
  }, []);

  const handleConfirmRemove = useCallback(() => {
    onRemove(entity.instanceId);
    setShowRemoveConfirm(false);
  }, [entity.instanceId, onRemove]);

  const handleCancelRemove = useCallback(() => {
    setShowRemoveConfirm(false);
  }, []);

  const held = useBoardHeld();
  const rowRef = useRef<HTMLDivElement>(null);
  const secondaryTriggerRef = useRef<HTMLButtonElement>(null);

  const handleToggleSecondaryActions = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setShowSecondaryActions((previous) => !previous);
  }, []);

  const handleCloseSecondaryActions = useCallback(() => {
    setShowSecondaryActions(false);
  }, []);

  const handleInitiativeChange = useCallback((init: number) => {
    if (roster) {
      void actions.roster.apply(roster.version, { type: "initiative", instanceId: entity.instanceId, initiative: init });
      return;
    }
    actions.stats.setInitiative(entity.instanceId, init);
  }, [actions, entity.instanceId, roster]);

  const handleMaxHpChange = useCallback((newMaxHp: number) => {
    actions.hp.setHp(entity.instanceId, newMaxHp);
  }, [actions.hp, entity.instanceId]);

  const handleCurrentHpChange = useCallback((newCurrentHp: number) => {
    actions.hp.setCurrentHp(entity.instanceId, newCurrentHp);
  }, [actions.hp, entity.instanceId]);

  const handleDeathSavesChange = useCallback((successes: number, failures: number) => {
    actions.combat.setDeathSaves(entity.instanceId, successes, failures);
  }, [actions.combat, entity.instanceId]);

  const handleSelectRow = (event: React.MouseEvent | React.KeyboardEvent) => {
    // Opening an editor puts the row under a double-click's second press. That press chose nobody.
    if ((targets?.draft || targets?.selecting) && event.detail > 1) return;
    const additive = event.ctrlKey || event.metaKey;
    if (targets && (targets.draft || targets.selecting || additive || event.shiftKey)) {
      const rows = event.currentTarget.closest("[data-player-rows]");
      // A player's range follows the rows as they stand, and replaces the choice unless it is added to it.
      const order = !gmView && rows ? [...rows.querySelectorAll<HTMLElement>("[data-roster-member]")].map(row => Number(row.dataset.rosterMember)) : undefined;
      targets.toggle(entity.instanceId, event.shiftKey, !order || additive, order);
    } else onSelect?.(entity.instanceId);
  };
  const checked = targets?.ids.includes(entity.instanceId);

  const isLive = mode === "live";
  const entityName = (gmView && entity.privateLabel) || entity.displayName || entity.name;
  const affiliation = entity.affiliation ?? entity.role;
  const board = React.useContext(EffectBoard);
  const statuses = !gmView && isLive ? statusEntries(entity, board) : [];
  const vitalStatus = isLive && hpDisplay === "exact" ? getVitalStatus(entity) : null;
  const offerBurial = isAwaitingBurial(vitalStatus);
  const canEditSaves = canControl && !readOnly;
  const showDeathSaves = vitalStatus === "dying" || vitalStatus === "dead" || (vitalStatus === "stable" && canEditSaves);
  // A player is shown the mark of their own and of the party's characters. The GM sees and corrects every one.
  const inPlay = !entity.inGrave && !entity.inReserve;
  const showReaction = isLive && inPlay && !watching && (gmView || canControl || entity.role === "pc");
  // With the board's targets the mark waits for a read after a lost reply; without them it is a plain send.
  const markReaction = !readOnly && canControl && !!actions && mode === "live"
    ? (mark: SpendMark) => targets ? targets.mark(mark) : actions.combat.setSpend(mark)
    : undefined;
  const marking = targets?.reaction;
  // HP and temporary HP open a reviewed editor. Nothing in a live row changes a balance by itself.
  const mayCorrect = canControl && hpDisplay === "exact" && isLive && !readOnly && !!targets &&
    targets.members.some(member => member.instanceId === entity.instanceId);
  const openTemp = !mayCorrect ? undefined : canMutate ? () => targets.begin("setTempHp", entity.instanceId)
    : () => targets.begin("setTempHp", entity.instanceId, String(entity.tempHp), targets.seen, undefined, actionSource);
  const openHp = mayCorrect && canMutate ? () => targets.begin("setCurrentHp", entity.instanceId) : undefined;
  const secondaryActionsId = `entity-secondary-actions-${entity.instanceId}`;


  const selectionMarker = <RowSelectionMarker isActive={isActive} isPinned={isPinned} onTogglePin={onTogglePin} />;

  const rowClassName = [
    styles.entityRow,
    targets && targetStyles.row,
    gmView && styles.gmRow,
    !gmView && isLive && styles.playerRow,
    isActive && styles.active,
    isSelected && styles.selected,
    vitalStatus && styles.down,
    showSecondaryActions && canMutate && styles.trayOpen,
  ].filter(Boolean).join(" ");

  return (
    <div
      ref={rowRef}
      className={rowClassName}
      data-roster-member={entity.instanceId}
      data-entity-instance-id={entity.instanceId}
      data-checked={!targets?.draft && checked || undefined}
      data-targeted={targets?.draft && checked || undefined}
      style={!gmView && isLive ? {
        "--public-effect": statuses.length === 1 ? JSON.stringify(statuses[0].name) : undefined,
        "--hp-fill": hpDisplay !== "exact" ? undefined : `${Math.min(100, entity.currentHp * 100 / Math.max(1, fullHpOf(entity)))}%`,
      } as React.CSSProperties : undefined}
      data-single-effect={statuses.length === 1 || undefined}
      data-watching={watching || undefined}
      data-compact-row={gmView || undefined}
      onClick={(e) => {
        if (isFromNestedControl(e)) return;
        // EditableField displays a focusable role="button" until editing starts.
        if (e.target instanceof Element && e.target.closest('[role="button"]') !== e.currentTarget) return;
        handleSelectRow(e);
      }}
      onContextMenu={canMutate ? (e) => {
        if (targets?.draft || leavesContextMenu(e)) return;
        e.preventDefault();
        setShowSecondaryActions(true);
      } : undefined}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return;
        }

        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (e.repeat) return;
        // On a player's board Space chooses the row and Enter opens it.
        if (e.key === " " && !gmView && targets && !e.shiftKey) targets.toggle(entity.instanceId);
        else handleSelectRow(e);
      }}
    >
      {targets && (!canMutate || targets.draft) && <TargetToggle member={entity} targets={targets} />}
      <div inert={!!targets?.draft} className={styles.initiativeTab} aria-label="Initiative value">
        {score ? score : canControl && actions ? (
          <EditableField
            key={roster?.version}
            type="number"
            value={entity.initiative}
            onChange={handleInitiativeChange}
            paused={held}
            min={-10}
            max={50}
            className={`${styles.statValue} ${styles.initiativeTabValue}`}
            displayClassName={styles.inlineNumberDisplay}
            inputClassName={styles.inlineNumberInput}
            compact
          />
        ) : (
          <span className={`${styles.statValue} ${styles.initiativeTabValue}`}>{shownScore(entity.initiativeEntered === false ? null : entity.initiative)}</span>
        )}
      </div>

      <div className={styles.entityRowTop}>
        <div className={styles.entityIdentity}>
          <CreatureMark iconKey={gmView ? entity.iconKey : playerIconKey(entity)} affiliation={gmView ? affiliation : undefined} />
          <h3 className={styles.entityName} title={entityName}>
            {canMutate && targets ? <button type="button" data-roster-target={entity.instanceId}
              aria-keyshortcuts="ArrowUp ArrowDown Space Shift+Space Enter"
              onClick={handleSelectRow}>{entityName}</button> : entityName}
          </h3>
          {!gmView && isLive && canControl && <strong className={styles.you}>You</strong>}
          {isSelected && !targets?.draft && gmView && selectionMarker}
          {vitalStatus && !gmView && <EntityVitalBadge status={vitalStatus} />}
          {entity.hidden && (
            <span className={styles.hiddenBadge} title="Players do not see this entity">
              <FiEyeOff aria-hidden="true" />
              Hidden
            </span>
          )}
        </div>
        <div inert={!!targets?.draft} className={styles.topControls}>
          {canMutate && mode === "edit" && (showRemoveConfirm ? (
            <InlineConfirm
              label="Remove?"
              confirmLabel="Confirm remove entity"
              cancelLabel="Cancel remove entity"
              onConfirm={handleConfirmRemove}
              onCancel={handleCancelRemove}
            />
          ) : (
            <button
              type="button"
              className={styles.entityRemoveButton}
              onClick={handleRemoveClick}
              title={`Remove ${entityName}`}
              aria-label={`Remove ${entityName} from encounter`}
            >
              ✕
            </button>
          ))}
          {canMutate && (
            <button
              ref={secondaryTriggerRef}
              type="button"
              className={`${styles.secondaryToggleButton}${showSecondaryActions ? ` ${styles.secondaryToggleOpen}` : ""}`}
              onClick={handleToggleSecondaryActions}
              aria-haspopup="dialog"
              aria-expanded={showSecondaryActions}
              aria-controls={secondaryActionsId}
              aria-label={`More actions for ${entityName}`}
              title="More actions"
            >
              ⋯
            </button>
          )}
        </div>
      </div>

      <div className={styles.entityRowContent} inert={!!targets?.draft}>
        <EntityHpStats
          entity={entity}
          mode={mode}
          canMutate={canMutate}
          onOpenTemp={openTemp}
          onOpenHp={openHp}
          onSetArmor={gmView && isLive && !readOnly && canMutate ? ac => actions.combat.setArmorClass(entity.instanceId, ac) : undefined}
          onSetMaxHp={gmView && isLive && !readOnly && canMutate ? hp => actions.combat.setMaxHp(entity.instanceId, hp) : undefined}
          inline={gmView ? { vital: vitalStatus ? VITAL_STATUS_LABEL[vitalStatus] : null } : undefined}
          hpDisplay={hpDisplay}
          onMaxHpChange={handleMaxHpChange}
          onCurrentHpChange={handleCurrentHpChange}
        />

        <StatusBadges member={entity} className={styles.entityConditions} slots={conditionSlots} row={gmView} />

        {showReaction && <EntityReaction entity={entity} name={entityName} controls={canControl} onMark={markReaction} locked={!!marking}
          recovery={marking?.id === entity.instanceId && marking.reading ? { reading: true, failed: marking.failed, retry: () => targets?.reread() } : undefined} />}

        {isLive && !readOnly && gmView && (
          <EntityRowLiveActions
            targets={canMutate ? targets : undefined}
            entity={canMutate && entity.privateLabel ? { ...entity, displayName: entity.privateLabel } : entity}
            canAdjustHp={canAdjustHp}
          />
        )}

        {isLive && !readOnly && gmView && canMutate && (
          <GraveSlot entityName={entityName} offered={offerBurial} onMove={() => moveToGrave?.(entity.instanceId)} />
        )}
      </div>

      {showDeathSaves && (
        <div className={styles.saves} inert={!!targets?.draft}>
          <DeathSaveTracker
            card={entity.rolls?.death}
            entityName={entityName}
            successes={entity.deathSaveSuccesses}
            failures={entity.deathSaveFailures}
            onChange={canEditSaves ? handleDeathSavesChange : undefined}
            stable={vitalStatus === "stable"}
            compact={gmView}
          />
        </div>
      )}

      {canMutate && showSecondaryActions && (
        <CombatantMenu
          roster={roster}
          id={secondaryActionsId}
          entity={entity}
          actions={actions}
          showMoveToGrave={isLive && !offerBurial}
          anchorRef={rowRef}
          triggerRef={secondaryTriggerRef}
          onClose={handleCloseSecondaryActions}
        />
      )}

      {isSelected && !targets?.draft && !gmView && !isLive && selectionMarker}
    </div>
  );
};

// Memoize to prevent re-renders when props haven't changed
export const DnD5eEntityRow = React.memo(DnD5eEntityRowComponent);
