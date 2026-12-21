import React, { useState } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { getHpStatus, HP_STATUS_LABEL, type HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { FiShield } from "react-icons/fi";
import { EditableField } from "src/components/FormControls/index.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import amountStyles from "./LiveHpActionControl.module.css";
import styles from "./DnD5eEntityRow.module.css";

type EntityHpStatsProps = {
  entity: DnD5eEntity;
  mode: "edit" | "live";
  /** May change maximum HP while preparing (GM). */
  canMutate: boolean;
  /** May change current HP during play (GM, or the player the entity is assigned to). */
  canControl: boolean;
  /** How much of the HP this viewer is shown. AC follows it: shown only with exact numbers. */
  hpDisplay?: HpDisplay;
  onMaxHpChange: (value: number) => void;
  onCurrentHpChange: (value: number) => void;
  tempEditScope?: string;
  onTempHpChange?: (value: number, input: string) => void | Promise<boolean>;
  /** Opens a player's reviewed editor for the temporary HP balance. */
  onOpenTemp?: () => void;
  /** Preparing: the GM sets an NPC's opening temporary HP. Setup records nothing for it. */
  onPrepTempHpChange?: (value: number) => void;
  /** The GM roster: the temporary HP sits beside the HP numbers, and a 0 HP state reads as a word after them. */
  inline?: { vital?: string | null };
};

export const EntityHpStats: React.FC<EntityHpStatsProps> = ({
  entity,
  mode,
  canMutate,
  canControl,
  hpDisplay = "exact",
  onMaxHpChange,
  onCurrentHpChange,
  tempEditScope,
  onTempHpChange,
  onOpenTemp,
  onPrepTempHpChange,
  inline,
}) => {
  if (hpDisplay === "hidden") return null;

  if (hpDisplay === "status") {
    const status = getHpStatus(entity);
    return (
      <div className={styles.entityStatsCompact}>
        <div className={`${styles.statItem} ${styles.statItemHp}`}>
          <span className={styles.statLabel}>HP</span>
          <span className={`${styles.statValue} ${styles.hpStatus}`} data-status={status}>{HP_STATUS_LABEL[status]}</span>
        </div>
      </div>
    );
  }

  const editTempHp = canControl ? onTempHpChange : undefined;
  const word = inline?.vital ? <span className={styles.vitalWord} data-vital={inline.vital.toLowerCase()}>{inline.vital}</span> : null;
  const tempItem = mode === "live" && (editTempHp || entity.tempHp > 0) && (
    <div className={`${styles.statItem} ${styles.statItemTempHp}`} data-empty={entity.tempHp > 0 ? undefined : true}>
      <span className={styles.statLabel}>Temp</span>
      <FiShield className={styles.tempShield} aria-hidden="true" />
      {editTempHp ? (
        <TempHpField key={tempEditScope} value={entity.tempHp} onChange={editTempHp} />
      ) : onOpenTemp ? (
        <button type="button" className={`${styles.statValue} ${styles.inlineNumberDisplay} ${amountStyles.tempButton}`}
          aria-label={`Temporary HP: ${entity.tempHp}. Edit`} onClick={onOpenTemp}>{entity.tempHp}</button>
      ) : <span className={styles.statValue}>{entity.tempHp}</span>}
    </div>
  );
  return (
    <div className={styles.entityStatsCompact}>
      <div className={`${styles.statItem} ${styles.statItemHp}`}>
        <span className={styles.statLabel}>HP</span>
        {mode === "edit" && !canMutate ? (
          <div className={styles.hpLiveDisplay}>
            <span className={`${styles.statValue} ${styles.hpCurrent}`}>{entity.currentHp}</span>
            <span className={styles.hpSeparator}>/ </span>
            <span className={`${styles.statValue} ${styles.hpMax}`}>{entity.maxHp}</span>
            {word}
            {inline && tempItem}
          </div>
        ) : mode === "edit" ? (
          // Preparing: a player character may arrive below full HP, so both numbers can be set.
          // Changing the maximum also restores current HP to it.
          <div className={styles.hpLiveDisplay}>
            <EditableField
              aria-label="Current HP"
              type="number"
              wholeNumber
              value={entity.currentHp}
              onChange={onCurrentHpChange}
              min={0}
              max={Math.floor(entity.maxHp)}
              className={`${styles.statValue} ${styles.hpCurrent}`}
              displayClassName={styles.inlineNumberDisplay}
              inputClassName={styles.inlineNumberInput}
              compact
            />
            <span className={styles.hpSeparator}>/ </span>
            <EditableField
              aria-label="Maximum HP"
              type="number"
              wholeNumber
              value={entity.maxHp}
              onChange={onMaxHpChange}
              min={1}
              max={9999}
              className={`${styles.statValue} ${styles.hpMax}`}
              displayClassName={styles.inlineNumberDisplay}
              inputClassName={styles.inlineNumberInput}
              compact
            />
          </div>
        ) : canControl ? (
          <div className={styles.hpLiveDisplay}>
            <EditableField
              aria-label="Current HP"
              type="number"
              wholeNumber
              value={entity.currentHp}
              onChange={onCurrentHpChange}
              min={0}
              max={canMutate ? 9999 : Math.floor(entity.maxHp)}
              className={`${styles.statValue} ${styles.hpCurrent}`}
              displayClassName={styles.inlineNumberDisplay}
              inputClassName={styles.inlineNumberInput}
              compact
            />
            <span className={styles.hpSeparator}>/ </span>
            <span className={`${styles.statValue} ${styles.hpMax}`}>{entity.maxHp}</span>
            {word}
            {inline && tempItem}
          </div>
        ) : (
          <div className={styles.hpLiveDisplay}>
            <span className={`${styles.statValue} ${styles.hpCurrent}`}>{entity.currentHp}</span>
            <span className={styles.hpSeparator}>/ </span>
            <span className={`${styles.statValue} ${styles.hpMax}`}>{entity.maxHp}</span>
            {word}
            {inline && tempItem}
          </div>
        )}
        {canMutate && (
          <span className={styles.hpBar} aria-hidden="true">
            <span data-level={hpLevel(entity)} style={{ width: `${Math.min(100, 100 * entity.currentHp / Math.max(1, entity.maxHp))}%` }} />
          </span>
        )}
      </div>

      {!inline && tempItem}

      {mode === "edit" && canMutate && onPrepTempHpChange && (
        <div className={`${styles.statItem} ${styles.statItemTempHp}`}>
          <span className={styles.statLabel}>Temp</span>
          <TempHpField value={entity.tempHp} onChange={onPrepTempHpChange} />
        </div>
      )}

      <div className={`${styles.statItem} ${styles.statItemAc}`}>
        <span className={styles.statLabel}>AC</span>
        <span className={styles.statValue}>{entity.ac}</span>
      </div>
    </div>
  );
};

const hpLevel = (entity: DnD5eEntity) => {
  const ratio = entity.currentHp / Math.max(1, entity.maxHp);
  return ratio <= 0.25 ? "low" : ratio <= 0.5 ? "warn" : "ok";
};

function TempHpField({ value, onChange }: { value: number; onChange: NonNullable<EntityHpStatsProps["onTempHpChange"]> }) {
  const [edit, setEdit] = useState<{ input: string; changed: boolean; status?: "pending" | "refused" }>();
  if (!edit) {
    return (
      <button type="button" className={`${styles.statValue} ${styles.inlineNumberDisplay} ${amountStyles.tempButton}`}
        aria-label={`Temporary HP: ${value}`} onClick={() => setEdit({ input: String(value), changed: false })}
        onKeyDown={event => {
          if (event.key === "Enter" && event.repeat) event.preventDefault();
        }}>
        {value}
      </button>
    );
  }

  const { input, changed, status } = edit;
  const amount = parseAmount(input, true);
  function commit() {
    if (status === "pending") return;
    const reply = amount !== null && (changed || amount !== value) ? onChange(amount, input) : undefined;
    // GM edits transfer to the versioned target draft. Players wait for their own request.
    if (!reply) {
      setEdit(undefined);
      return;
    }
    setEdit({ input, changed, status: "pending" });
    void reply.then(accepted => setEdit(accepted ? undefined : { input, changed, status: "refused" }));
  }

  return (
    <AmountField inline aria-label="Temporary HP" className={styles.inlineNumberInput}
      value={input} amount={amount} ref={focusAmount}
      onChange={event => setEdit({ input: event.target.value, changed: true })}
      readOnly={status === "pending"}
      onBlur={status ? undefined : commit}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== "Escape" && event.key !== "Enter")) return;
        event.preventDefault();
        event.stopPropagation();
        if (status === "pending") return;
        if (event.key === "Escape") setEdit(undefined);
        else if (!event.repeat && amount !== null) commit();
      }} />
  );
}

function focusAmount(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}
