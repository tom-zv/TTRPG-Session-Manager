import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { FiX } from "react-icons/fi";
import type { PcCondition, PcConditionId, PcRestKind, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { NumberStepper } from "src/components/FormControls/NumberStepper.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { MasteryOfDeath } from "../monk/MasteryOfDeath.js";
import { useCommand } from "../useCommand.js";
import { useDraftSubmission } from "../useDraftSubmission.js";
import styles from "../PcSheetFrame.module.css";

const wholeNumber = (text: string, max: number) => {
  const value = Number(text);
  return text.trim() !== "" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;
};

const hpText = (sheet: PcSheet) =>
  `Hit points: ${sheet.vitals.currentHp} of ${sheet.vitals.maxHp}${sheet.vitals.tempHp ? `, ${sheet.vitals.tempHp} temporary` : ""}.`;

const hpRevisions = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });

/**
 * Amount, then Damage or Heal: the everyday HP change, inline in the vitals. Pressing either without
 * an amount moves to the amount. Enter does nothing, so a typed number never guesses a direction.
 */
export function HpAdjust() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState("");
  const value = wholeNumber(amount, PC_LIMITS.amount);
  const { currentHp, maxHp } = sheet.vitals;

  const send = async (request: (from: PcSheet, amount: number) => PcSheetCommand) => {
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    // The amount is taken as soon as it is sent, and comes back if the change is not made.
    setAmount("");
    const outcome = await command.submit(request(sheet, value), {
      describe: hpText, current: hpText, rebuild: from => request(from, value), optimistic: true,
    });
    if (outcome && outcome.kind !== "ok") setAmount(typed => typed || String(value));
  };

  return (
    <>
      <div className={styles.hpAdjust} role="group" aria-label="Change hit points">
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
        <Button
          size="sm"
          className={styles.adjustButton}
          disabled={!canRun(context, "damage") || command.blocked}
          onClick={() => void send((from, amount) => ({ kind: "damage", amount, expected: hpRevisions(from) }))}
        >
          Damage
        </Button>
        <Button
          size="sm"
          className={styles.adjustButton}
          disabled={!canRun(context, "setHp") || command.blocked || currentHp >= maxHp}
          onClick={() => void send((from, amount) => ({
            kind: "setHp", hp: Math.min(from.vitals.maxHp, from.vitals.currentHp + amount), expected: hpRevisions(from),
          }))}
        >
          Heal
        </Button>
      </div>
      <MasteryOfDeath amount={value} send={send} blocked={command.blocked} />
      <CommandNote command={command} />
    </>
  );
}

const fieldValue = {
  setHp: (sheet: PcSheet) => sheet.vitals.currentHp,
  setTempHp: (sheet: PcSheet) => sheet.vitals.tempHp,
  setExhaustion: (sheet: PcSheet) => sheet.vitals.exhaustion,
};

const fieldSummary = {
  setHp: hpText,
  setTempHp: (sheet: PcSheet) => `Temporary HP: ${sheet.vitals.tempHp}.`,
  setExhaustion: (sheet: PcSheet) => `Exhaustion level ${sheet.vitals.exhaustion}.`,
};

/**
 * Until the user types, the field shows the canonical value, so a change from another control or
 * from elsewhere (damage absorbed by temporary HP, a conflict) never leaves a stale number to send
 * back. A typed value is kept until it is saved (06-R5).
 */
function NumberCommandField({ label, setLabel, max, kind, focusOnOpen = false }: {
  label: string; setLabel: string; max: number; kind: "setHp" | "setTempHp" | "setExhaustion";
  /** Takes focus when its popover opens. */
  focusOnOpen?: boolean;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const submission = useDraftSubmission();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(fieldValue[kind](sheet));
  const value = wholeNumber(text, max);
  const edit = (next: string) => {
    submission.changed();
    setDraft(next);
  };
  useEffect(() => {
    if (focusOnOpen) document.getElementById(id)?.focus();
  }, [focusOnOpen, id]);
  const request = (number: number): PcSheetCommand => {
    const expected = { play: sheet.revisions.play };
    switch (kind) {
      case "setHp":
        return { kind, hp: number, expected: { build: sheet.revisions.build, ...expected } };
      case "setTempHp":
        return { kind, hp: number, expected };
      case "setExhaustion":
        return { kind, level: number, expected };
    }
  };
  return (
    <>
      <label htmlFor={id} className={styles.stepperLabel}>{label}</label>
      {/* React skips onChange when a selection is replaced with identical text. */}
      <span onInput={event => {
        if (event.target instanceof HTMLInputElement && event.target.value === text) edit(text);
      }}>
        <NumberStepper
          id={id}
          aria-label={label}
          className={styles.stepper}
          min={0}
          max={max}
          value={text}
          onChange={edit}
        />
      </span>
      <Button
        size="sm"
        variant="secondary"
        aria-label={setLabel}
        aria-describedby={kind === "setTempHp" && sheet.vitals.tempHp > 0 ? `${id}-replace` : undefined}
        disabled={!canRun(context, kind) || command.locked || value === undefined}
        onClick={async () => {
          if (value === undefined) return;
          const isCurrent = submission.begin();
          const outcome = await command.submit(request(value), { describe: fieldSummary[kind], current: fieldSummary[kind] });
          if (outcome?.kind === "ok" && isCurrent()) setDraft(null);
        }}
      >
        Set
      </Button>
      <div className={styles.stepperNote}>
        {kind === "setTempHp" && sheet.vitals.tempHp > 0 &&
          <small id={`${id}-replace`}>Set replaces temporary HP even on a tie. Close without setting to keep them.</small>}
        <CommandNote command={command} />
      </div>
    </>
  );
}

const conditionSummary = (sheet: PcSheet) => sheet.vitals.conditions.length === 0
  ? "No lasting conditions."
  : `Conditions: ${sheet.vitals.conditions.map(entry => entry.name).join(", ")}.`;

const newConditionId = () => (globalThis.crypto?.randomUUID?.() ?? `condition-${Date.now()}`) as PcConditionId;

const EXPIRY_LABEL: Record<PcRestKind, string> = { short: "until a rest", long: "until a long rest" };

export function ConditionsField() {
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

/**
 * After an outside press closes the popover, the pressed element takes focus if it can. When it
 * cannot (plain text, the character name), focus would otherwise fall to <body> and the keyboard
 * sequence would lose its place, so it returns to the popover's anchor instead (03-R4). The check runs on the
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

type VitalsPopoverProps = {
  id: string;
  /** Accessible name and visible title, e.g. "Edit vitals" and "Vitals". */
  label: string;
  title: string;
  /** The control the popover hangs from; Escape and Close return focus to it. */
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
};

/** A persistent-state editor anchored to its control, available only outside an encounter binding (surfaces U3). */
export function VitalsPopover({ id, label, title, anchorRef, onClose, children }: VitalsPopoverProps) {
  return (
    <Popover
      id={id}
      label={label}
      anchorRef={anchorRef}
      className={styles.vitalsPopover}
      onClose={(_returnFocus, outsideTarget) => {
        onClose();
        if (outsideTarget) restoreFocusAfterOutsidePress(anchorRef);
      }}
    >
      <div className={styles.vitalsTitleRow}>
        <span className={styles.vitalsTitle}>{title}</span>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={<FiX aria-hidden="true" />}
          aria-label={`Close ${title.toLowerCase()}`}
          onClick={() => {
            onClose();
            anchorRef.current?.focus();
          }}
        />
      </div>
      {children}
    </Popover>
  );
}

/** Exact current and temporary HP, for what Damage and Heal do not cover. */
export function HpFields() {
  const { sheet } = usePcSheetAdapter();
  return (
    <div className={styles.stepperGrid}>
      <NumberCommandField label="Current HP" setLabel="Set current HP" max={sheet.vitals.maxHp} kind="setHp" focusOnOpen />
      <NumberCommandField label="Temporary HP" setLabel="Set temporary HP" max={PC_LIMITS.amount} kind="setTempHp" />
    </div>
  );
}

export function ExhaustionField() {
  return (
    <div className={styles.stepperGrid}>
      <NumberCommandField label="Exhaustion" setLabel="Set exhaustion" max={PC_LIMITS.exhaustion} kind="setExhaustion" focusOnOpen />
    </div>
  );
}
