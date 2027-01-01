import React, { useState } from "react";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { getHpStatus, HP_STATUS_LABEL, type HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { FiShield } from "react-icons/fi";
import { EditableField } from "src/components/FormControls/index.js";
import { ArmorValue } from "src/pages/Compendium/components/ArmorCard/ArmorCard.js";
import { FullHp } from "src/pages/Compendium/components/ArmorCard/HpCard.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { TypedArmor } from "./TypedArmor.js";
import { TypedMaximum } from "./TypedMaximum.js";
import amountStyles from "./LiveHpActionControl.module.css";
import styles from "./DnD5eEntityRow.module.css";
import { useBoardHeld } from "../BoardHold.js";

type EntityHpStatsProps = {
  entity: DnD5eEntity;
  mode: "edit" | "live";
  /** May change maximum HP while preparing (GM). */
  canMutate: boolean;
  /** How much of the HP this viewer is shown. AC follows it: shown only with exact numbers. */
  hpDisplay?: HpDisplay;
  onMaxHpChange: (value: number) => void;
  onCurrentHpChange: (value: number) => void;
  /** Opens the reviewed editor for the temporary HP balance. */
  onOpenTemp?: () => void;
  /** Opens the GM's reviewed correction of current HP. */
  onOpenHp?: () => void;
  /** Preparing: the GM sets an NPC's opening temporary HP. Setup records nothing for it. */
  onPrepTempHpChange?: (value: number) => void;
  /** The GM types an Armor Class for this fight. */
  onSetArmor?: (ac: number | null) => Promise<boolean>;
  /** The GM types the own maximum in a fight. */
  onSetMaxHp?: (hp: number) => Promise<boolean>;
  /** The GM roster: the temporary HP sits beside the HP numbers, and a 0 HP state reads as a word after them. */
  inline?: { vital?: string | null };
};

export const EntityHpStats: React.FC<EntityHpStatsProps> = ({
  entity,
  mode,
  canMutate,
  hpDisplay = "exact",
  onMaxHpChange,
  onCurrentHpChange,
  onOpenTemp,
  onOpenHp,
  onPrepTempHpChange,
  onSetArmor,
  onSetMaxHp,
  inline,
}) => {
  const held = useBoardHeld();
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

  const fullHp = fullHpOf(entity), maximum = <FullHp fullHp={fullHp} card={entity.hpCard} />;
  const word = inline?.vital ? <span className={styles.vitalWord} data-vital={inline.vital.toLowerCase()}>{inline.vital}</span> : null;
  const tempItem = mode === "live" && ((canMutate && onOpenTemp) || entity.tempHp > 0) && (
    <div className={`${styles.statItem} ${styles.statItemTempHp}`} data-empty={entity.tempHp > 0 ? undefined : true}>
      <span className={styles.statLabel}>Temp</span>
      <FiShield className={styles.tempShield} aria-hidden="true" />
      {onOpenTemp ? (
        <button type="button" className={`${styles.statValue} ${styles.inlineNumberDisplay} ${amountStyles.tempButton}`}
          aria-label={`Temporary HP: ${entity.tempHp}${canMutate ? "" : ". Edit"}`} onKeyDown={ignoreRepeat} onClick={onOpenTemp}>{entity.tempHp}</button>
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
            <span className={`${styles.statValue} ${styles.hpMax}`}>{maximum}</span>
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
              paused={held}
              min={0}
              max={Math.floor(fullHp)}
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
              paused={held}
              min={1}
              max={9999}
              className={`${styles.statValue} ${styles.hpMax}`}
              displayClassName={styles.inlineNumberDisplay}
              inputClassName={styles.inlineNumberInput}
              compact
            />
            {fullHp !== entity.maxHp && <span className={styles.hpInUse}>in use {maximum}</span>}
          </div>
        ) : (
          <div className={styles.hpLiveDisplay}>
            {onOpenHp ? <button type="button" className={`${styles.statValue} ${styles.hpCurrent} ${styles.inlineNumberDisplay}`}
              aria-label={`Current HP: ${entity.currentHp}`} title="Correct HP" onKeyDown={ignoreRepeat} onClick={onOpenHp}>{entity.currentHp}</button>
              : <span className={`${styles.statValue} ${styles.hpCurrent}`}>{entity.currentHp}</span>}
            <span className={styles.hpSeparator}>/ </span>
            <span className={`${styles.statValue} ${styles.hpMax}`}>
              {onSetMaxHp ? <FullHp fullHp={fullHp} card={entity.hpCard ?? { total: fullHp, base: { source: "Own maximum", total: entity.maxHp }, counts: [], calls: [], lost: [] }}>
                <TypedMaximum goesHome={entity.role === "pc"} onSet={onSetMaxHp} /></FullHp> : maximum}
            </span>
            {word}
            {inline && tempItem}
          </div>
        )}
        {canMutate && (
          <span className={styles.hpBar} aria-hidden="true">
            <span data-level={hpLevel(entity)} style={{ width: `${Math.min(100, 100 * entity.currentHp / Math.max(1, fullHp))}%` }} />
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
        <span className={styles.statValue}><ArmorValue ac={entity.ac} card={entity.armorCard}>{onSetArmor && <TypedArmor typed={entity.typedAc} onSet={onSetArmor} />}</ArmorValue></span>
      </div>
    </div>
  );
};

const hpLevel = (entity: DnD5eEntity) => {
  const ratio = entity.currentHp / Math.max(1, fullHpOf(entity));
  return ratio <= 0.25 ? "low" : ratio <= 0.5 ? "warn" : "ok";
};

/** A key still held from the last action opens nothing. */
function ignoreRepeat(event: React.KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}

/** Preparing: a quick edit of the opening balance. */
function TempHpField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const held = useBoardHeld();
  const [edit, setEdit] = useState<{ input: string; changed: boolean }>();
  if (!edit) {
    return (
      <button type="button" className={`${styles.statValue} ${styles.inlineNumberDisplay} ${amountStyles.tempButton}`}
        aria-label={`Temporary HP: ${value}`} onClick={() => setEdit({ input: String(value), changed: false })}
        onKeyDown={ignoreRepeat}>
        {value}
      </button>
    );
  }

  const { input, changed } = edit;
  const amount = parseAmount(input, true);
  function commit() {
    if (held) return;
    if (amount !== null && (changed || amount !== value)) onChange(amount);
    setEdit(undefined);
  }

  return (
    <AmountField inline aria-label="Temporary HP" className={styles.inlineNumberInput}
      value={input} amount={amount} ref={focusAmount}
      onChange={event => setEdit({ input: event.target.value, changed: true })}
      onBlur={commit}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== "Escape" && event.key !== "Enter")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") setEdit(undefined);
        else if (!event.repeat && amount !== null) commit();
      }} />
  );
}

function focusAmount(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}
