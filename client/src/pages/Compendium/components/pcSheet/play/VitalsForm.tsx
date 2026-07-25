import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { FiX } from "react-icons/fi";
import type { PcCondition, PcConditionId, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { NumberStepper } from "src/components/FormControls/NumberStepper.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "../PcSheetFrame.module.css";

const wholeNumber = (text: string, max: number) => {
  const value = Number(text);
  return text.trim() !== "" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;
};

const hpText = (sheet: PcSheet) =>
  `Hit points: ${sheet.vitals.currentHp} of ${sheet.vitals.maxHp}${sheet.vitals.tempHp ? `, ${sheet.vitals.tempHp} temporary` : ""}.`;

function HitPointsField() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const headingId = useId();
  const [amount, setAmount] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // The popover opens on the amount, the most common edit.
  useEffect(() => inputRef.current?.focus(), []);
  const value = wholeNumber(amount, PC_LIMITS.amount);
  const { currentHp, maxHp } = sheet.vitals;
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  const canHp = canRun(context, "setHp") && !command.locked;

  const setHp = async (hp: number) => {
    const outcome = await command.submit(
      { kind: "setHp", hp, expected },
      { describe: hpText, current: hpText },
    );
    if (outcome?.kind === "ok") setAmount("");
  };

  const damage = async (amount: number) => {
    const outcome = await command.submit({ kind: "damage", amount, expected }, { describe: hpText, current: hpText });
    if (outcome?.kind === "ok") setAmount("");
  };

  return (
    <section className={styles.vitalsSection} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.vitalsHeading}>Hit points</h3>
      <div className={styles.hpAdjust}>
        <label htmlFor={id} className="visually-hidden">Amount</label>
        <input
          ref={inputRef}
          id={id}
          className={styles.amountInput}
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          placeholder="Amount"
          value={amount}
          onChange={event => setAmount(event.target.value)}
        />
        <Button size="sm" className={styles.damageButton} disabled={!canRun(context, "damage") || command.locked || !value} onClick={() => value && void damage(value)}>
          Damage
        </Button>
        <Button size="sm" className={styles.healButton} disabled={!canHp || !value || currentHp >= maxHp} onClick={() => value && void setHp(Math.min(maxHp, currentHp + value))}>
          Heal
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Set current HP"
          disabled={!canHp || value === undefined || value > maxHp}
          onClick={() => value !== undefined && void setHp(value)}
        >
          Set
        </Button>
      </div>
      <CommandNote command={command} />
    </section>
  );
}

const fieldValue = {
  setTempHp: (sheet: PcSheet) => sheet.vitals.tempHp,
  setExhaustion: (sheet: PcSheet) => sheet.vitals.exhaustion,
};

const fieldSummary = {
  setTempHp: (sheet: PcSheet) => `Temporary HP: ${sheet.vitals.tempHp}.`,
  setExhaustion: (sheet: PcSheet) => `Exhaustion level ${sheet.vitals.exhaustion}.`,
};

/**
 * Until the user types, the field shows the canonical value, so a change from another control or
 * from elsewhere (damage absorbed by temporary HP, a conflict) never leaves a stale number to send
 * back. A typed value is kept until it is saved (06-R5).
 */
function NumberCommandField({ label, setLabel, max, kind }: {
  label: string; setLabel: string; max: number; kind: "setTempHp" | "setExhaustion";
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(fieldValue[kind](sheet));
  const value = wholeNumber(text, max);
  return (
    <>
      <label htmlFor={id} className={styles.stepperLabel}>{label}</label>
      <NumberStepper
        id={id}
        aria-label={label}
        className={styles.stepper}
        min={0}
        max={max}
        value={text}
        onChange={setDraft}
      />
      <Button
        size="sm"
        variant="secondary"
        aria-label={setLabel}
        disabled={!canRun(context, kind) || command.locked || value === undefined}
        onClick={async () => {
          if (value === undefined) return;
          const expected = { play: sheet.revisions.play };
          const outcome = await command.submit(
            kind === "setTempHp" ? { kind, hp: value, expected } : { kind, level: value, expected },
            { describe: fieldSummary[kind], current: fieldSummary[kind] },
          );
          if (outcome?.kind === "ok") setDraft(null);
        }}
      >
        Set
      </Button>
      <div className={styles.stepperNote}><CommandNote command={command} /></div>
    </>
  );
}

const conditionSummary = (sheet: PcSheet) => sheet.vitals.conditions.length === 0
  ? "No lasting conditions."
  : `Conditions: ${sheet.vitals.conditions.map(entry => entry.name).join(", ")}.`;

const newConditionId = () => (globalThis.crypto?.randomUUID?.() ?? `condition-${Date.now()}`) as PcConditionId;

const EXPIRY_LABEL: Record<PcRestKind, string> = { short: "until a rest", long: "until a long rest" };

function ConditionsField() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const headingId = useId();
  const nameId = useId();
  const endsId = useId();
  const [name, setName] = useState("");
  const [ends, setEnds] = useState<"" | PcRestKind>("");
  const conditions = sheet.vitals.conditions;
  const allowed = canRun(context, "setConditions") && !command.locked;

  const save = (next: PcCondition[]) => command.submit(
    { kind: "setConditions", conditions: next, expected: { play: sheet.revisions.play } },
    { describe: conditionSummary, current: conditionSummary },
  );

  return (
    <section className={styles.vitalsSection} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.vitalsHeading}>Lasting conditions</h3>
      {conditions.length > 0 && (
        <ul className={styles.chipList}>
          {conditions.map(condition => (
            <li key={condition.id} className={styles.conditionChip}>
              <span>{condition.name}</span>
              {condition.expiresOn && <span className={styles.conditionExpiry}>{EXPIRY_LABEL[condition.expiresOn]}</span>}
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon={<FiX aria-hidden="true" />}
                className={styles.chipRemove}
                aria-label={`Remove ${condition.name}`}
                disabled={!allowed}
                onClick={() => void save(conditions.filter(entry => entry.id !== condition.id))}
              />
            </li>
          ))}
        </ul>
      )}
      <form
        className={styles.conditionAdd}
        onSubmit={async event => {
          event.preventDefault();
          if (!allowed || !name.trim()) return;
          const added: PcCondition = { id: newConditionId(), name: name.trim(), ...(ends ? { expiresOn: ends } : {}) };
          const outcome = await save([...conditions, added]);
          if (outcome?.kind === "ok") {
            setName("");
            setEnds("");
          }
        }}
      >
        <label htmlFor={nameId} className="visually-hidden">New condition</label>
        <input id={nameId} className={styles.conditionName} placeholder="New condition" value={name} maxLength={PC_LIMITS.label} onChange={event => setName(event.target.value)} />
        <label htmlFor={endsId} className="visually-hidden">Ends on</label>
        <select id={endsId} className={styles.conditionEnds} value={ends} onChange={event => setEnds(event.target.value as "" | PcRestKind)}>
          <option value="">Until removed</option>
          <option value="short">Short or long rest</option>
          <option value="long">Long rest</option>
        </select>
        <Button size="sm" type="submit" aria-label="Add condition" disabled={!allowed || !name.trim()}>Add</Button>
      </form>
      <CommandNote command={command} />
    </section>
  );
}

type VitalsPopoverProps = {
  id: string;
  /** The HP card the popover hangs from; Escape and Close return focus to it. */
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
};

/**
 * After an outside press closes the popover, the pressed element takes focus if it can. When it
 * cannot (plain text, the character name), focus would otherwise fall to <body> and the keyboard
 * sequence would lose its place, so it returns to the HP card instead (03-R4). The check runs on the
 * press's click, after the browser has moved focus for mouse and touch alike.
 */
function restoreFocusAfterOutsidePress(anchorRef: RefObject<HTMLElement | null>) {
  const stop = () => {
    document.removeEventListener("click", restore, true);
    document.removeEventListener("pointerdown", stop, true);
  };
  const restore = () => {
    stop();
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (anchorRef.current?.isConnected) anchorRef.current.focus();
  };
  document.addEventListener("click", restore, true);
  // A press that never became a click (dragged away) must not refocus on some later click.
  document.addEventListener("pointerdown", stop, true);
}

/** Persistent vitals editor anchored to the HP card, available only outside an encounter binding (surfaces U3). */
export function VitalsPopover({ id, anchorRef, onClose }: VitalsPopoverProps) {
  return (
    <Popover
      id={id}
      label="Edit vitals"
      anchorRef={anchorRef}
      className={styles.vitalsPopover}
      onClose={(_returnFocus, outsideTarget) => {
        onClose();
        if (outsideTarget) restoreFocusAfterOutsidePress(anchorRef);
      }}
    >
      <div className={styles.vitalsTitleRow}>
        <span className={styles.vitalsTitle}>Vitals</span>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={<FiX aria-hidden="true" />}
          aria-label="Close vitals"
          onClick={() => {
            onClose();
            anchorRef.current?.focus();
          }}
        />
      </div>
      <HitPointsField />
      <div className={styles.stepperGrid}>
        <NumberCommandField label="Temporary HP" setLabel="Set temporary HP" max={PC_LIMITS.amount} kind="setTempHp" />
        <NumberCommandField label="Exhaustion" setLabel="Set exhaustion" max={PC_LIMITS.exhaustion} kind="setExhaustion" />
      </div>
      <ConditionsField />
    </Popover>
  );
}
