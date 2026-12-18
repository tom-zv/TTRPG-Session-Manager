import type { CombatEventSource } from "shared/DTO/combatStats.js";
import React, { useCallback, useRef, useState } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { FiEyeOff } from "react-icons/fi";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { EditableField } from "src/components/FormControls/index.js";
import { EntityHpStats } from "./EntityHpStats.js";
import { EntityRowLiveActions } from "./EntityRowLiveActions.js";
import { EntityRowSecondaryActions } from "./EntityRowSecondaryActions.js";
import { DeathSaveTracker } from "./DeathSaveTracker.js";
import { EntityVitalBadge } from "./EntityVitalBadge.js";
import { InlineConfirm } from "./InlineConfirm.js";
import { RowSelectionMarker } from "./RowSelectionMarker.js";
import { getVitalStatus, isAwaitingBurial } from "./vitalStatus.js";
import { isFromNestedControl } from "./rowEvents.js";
import type { RosterContext } from "../GroupRow.js";
import { GiTombstone } from "react-icons/gi";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { TargetToggle } from "../TargetBar.js";
import targetStyles from "../TargetBar.module.css";
import { LiveHpActionControl } from "./LiveHpActionControl.js";
import styles from "./DnD5eEntityRow.module.css";

type DnD5eEntityRowProps = {
  entity: DnD5eEntity;
  roster?: RosterContext;
  targets?: CombatTargets;
  tempEditor?: Pick<CombatTargets, "scope" | "version" | "editTempHp">;
  isActive: boolean;
  isSelected?: boolean;
  mode: "edit" | "live";
  actions: DnD5eEncounterActions;
  onRemove: (entityId: number) => void;
  /** GM powers: change membership, maximum HP, the grave and template options. */
  canMutate?: boolean;
  /** Run this entity. HP values and death saves additionally require exact HP. Defaults to `canMutate`. */
  canControl?: boolean;
  /** Damage or heal this entity. Defaults to `canControl`. */
  canAdjustHp?: boolean;
  /** How much of the HP this viewer is shown. */
  hpDisplay?: HpDisplay;
  /** A board that only follows the fight: no HP actions, not even disabled ones. */
  readOnly?: boolean;
  actionSource: CombatEventSource;
  guardSelfDamage: boolean;
  onSelect?: (entityId: number) => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
};

const DnD5eEntityRowComponent: React.FC<DnD5eEntityRowProps> = ({
  entity,
  roster,
  targets,
  tempEditor,
  isActive,
  isSelected = false,
  mode,
  actions,
  onRemove,
  canMutate = true,
  canControl = canMutate,
  canAdjustHp = canControl,
  hpDisplay = "exact",
  readOnly = false,
  actionSource,
  guardSelfDamage,
  onSelect,
  isPinned,
  onTogglePin,
}) => {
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

  const tempVersion = useRef(tempEditor?.version);
  const handleTempHpChange = useCallback((value: number) => {
    if (canMutate) {
      if (tempVersion.current !== undefined) tempEditor?.editTempHp(entity.instanceId, value, tempVersion.current);
      return;
    }
    actions.hp.setTempHp(actionSource, entity.instanceId, value);
  }, [actions.hp, entity.instanceId, actionSource, canMutate, tempEditor]);

  const handleDeathSavesChange = useCallback((successes: number, failures: number) => {
    actions.combat.setDeathSaves(entity.instanceId, successes, failures);
  }, [actions.combat, entity.instanceId]);

  const handleSelectRow = (event: React.MouseEvent | React.KeyboardEvent) => {
    if (targets && (targets.draft || event.ctrlKey || event.metaKey || event.shiftKey)) {
      targets.toggle(entity.instanceId, event.shiftKey);
    } else onSelect?.(entity.instanceId);
  };
  const checked = targets?.ids.includes(entity.instanceId);

  const isLive = mode === "live";
  const entityName = (canMutate && entity.privateLabel) || entity.displayName || entity.name;
  const affiliation = entity.affiliation ?? entity.role;
  const vitalStatus = isLive && hpDisplay === "exact" ? getVitalStatus(entity) : null;
  const offerBurial = isAwaitingBurial(vitalStatus);
  const showDeathSaves = vitalStatus === "dying" || vitalStatus === "stable" || vitalStatus === "dead";
  const secondaryActionsId = `entity-secondary-actions-${entity.instanceId}`;

  const conditionNames = entity.conditions?.map((condition) => condition.name).join(", ");
  const hasConditions = Boolean(conditionNames);

  const rowClassName = [
    styles.entityRow,
    targets && targetStyles.row,
    canMutate && styles.gmRow,
    isActive && styles.active,
    isSelected && styles.selected,
    vitalStatus && styles.down,
    showSecondaryActions && canMutate && styles.trayOpen,
  ].filter(Boolean).join(" ");

  return (
    <div
      ref={rowRef}
      className={rowClassName}
      data-entity-instance-id={entity.instanceId}
      data-checked={!targets?.draft && checked || undefined}
      data-targeted={targets?.draft && checked || undefined}
      data-compact-row={canMutate || undefined}
      onClick={(e) => {
        if (isFromNestedControl(e)) return;
        // EditableField displays a focusable role="button" until editing starts.
        if (e.target instanceof Element && e.target.closest('[role="button"]') !== e.currentTarget) return;
        handleSelectRow(e);
      }}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return;
        }

        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleSelectRow(e);
        }
      }}
    >
      {targets && <TargetToggle member={entity} targets={targets} />}
      <div inert={!!targets?.draft} className={styles.initiativeTab} aria-label="Initiative value">
        {canControl && actions ? (
          <EditableField
            key={roster?.version}
            type="number"
            value={entity.initiative}
            onChange={handleInitiativeChange}
            min={-10}
            max={50}
            className={`${styles.statValue} ${styles.initiativeTabValue}`}
            displayClassName={styles.inlineNumberDisplay}
            inputClassName={styles.inlineNumberInput}
            compact
          />
        ) : (
          <span className={`${styles.statValue} ${styles.initiativeTabValue}`}>{entity.initiative}</span>
        )}
      </div>

      <div className={styles.entityRowTop}>
        <div className={styles.entityIdentity}>
          {canMutate && (
            <span className={styles.affiliation} title={affiliation} aria-hidden="true">
              {affiliation[0].toUpperCase()}
            </span>
          )}
          <h3 className={styles.entityName} title={entityName}>{entityName}</h3>
          {vitalStatus && <EntityVitalBadge status={vitalStatus} />}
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

      <div className={styles.entityRowContent} inert={!!targets?.draft}
        onFocusCapture={() => { tempVersion.current = tempEditor?.version; }}>
        <EntityHpStats
          entity={entity}
          mode={mode}
          canMutate={canMutate}
          canControl={canControl}
          hpDisplay={hpDisplay}
          onMaxHpChange={handleMaxHpChange}
          onCurrentHpChange={handleCurrentHpChange}
          tempEditScope={tempEditor?.scope}
          onTempHpChange={canMutate && !tempEditor ? undefined : handleTempHpChange}
        />

        {hasConditions && (
          <div className={styles.entityConditions} title={conditionNames}>
            <strong>Conditions:</strong> {conditionNames}
          </div>
        )}

        {isLive && !readOnly && (targets && targets.selected.length ? (
          <div className={styles.entityActionsPrimary}>
            <LiveHpActionControl entityName={entityName} disabled={!canAdjustHp}
              onDamage={amount => targets.begin("damage", entity.instanceId, amount)}
              onHeal={amount => targets.begin("heal", entity.instanceId, amount)} />
            {offerBurial && <button type="button" className={`${styles.actionButton} ${styles.buryButton}`}
              aria-label={`Move ${entityName} to the grave`} title={`Move ${entityName} to the grave`}
              onClick={() => actions.combat.moveToGrave(entity.instanceId)}>
              <GiTombstone aria-hidden="true" /> Bury
            </button>}
          </div>
        ) : (
          <EntityRowLiveActions
            entity={canMutate && entity.privateLabel ? { ...entity, displayName: entity.privateLabel } : entity}
            canMutate={canMutate}
            canAdjustHp={canAdjustHp}
            hpDisplay={hpDisplay}
            actionSource={actionSource}
            guardSelfDamage={guardSelfDamage}
            actions={actions}
            offerBurial={offerBurial}
          />
        ))}
      </div>

      {showDeathSaves && (
        <div className={styles.saves} inert={!!targets?.draft}>
          <DeathSaveTracker
            entityName={entityName}
            successes={entity.deathSaveSuccesses}
            failures={entity.deathSaveFailures}
            onChange={canControl ? handleDeathSavesChange : undefined}
          />
        </div>
      )}

      {canMutate && showSecondaryActions && (
        <EntityRowSecondaryActions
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

      {isSelected && !targets?.draft && (
        <RowSelectionMarker isActive={isActive} isPinned={isPinned} onTogglePin={onTogglePin} />
      )}
    </div>
  );
};

// Memoize to prevent re-renders when props haven't changed
export const DnD5eEntityRow = React.memo(DnD5eEntityRowComponent);
