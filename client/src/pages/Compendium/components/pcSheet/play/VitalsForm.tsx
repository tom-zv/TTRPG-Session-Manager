import { useId, useState } from "react";
import type { PcCondition, PcConditionId, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter, type PcCommandOutcome } from "../adapter.js";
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
  const { sheet, context, run } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const [amount, setAmount] = useState("");
  const value = wholeNumber(amount, PC_LIMITS.amount);
  const { currentHp, maxHp, tempHp } = sheet.vitals;
  const canHp = canRun(context, "setHp") && !command.pending;

  const setHp = async (hp: number) => {
    const outcome = await command.submit(
      { kind: "setHp", hp, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
      { describe: hpText },
    );
    if (outcome?.kind === "ok") setAmount("");
  };

  // Temporary HP absorbs damage first. Without a compound damage command this sends two explicit
  // commands in order; the second uses the revisions returned by the first.
  const damage = async (dealt: number) => {
    const absorbed = Math.min(tempHp, dealt);
    const remaining = dealt - absorbed;
    const outcome = await command.submit(async (): Promise<PcCommandOutcome> => {
      let current = sheet;
      if (absorbed > 0) {
        const result = await run({ kind: "setTempHp", hp: tempHp - absorbed, expected: { play: current.revisions.play } });
        if (result.kind !== "ok") return result;
        current = result.sheet;
      }
      if (remaining === 0) return { kind: "ok", sheet: current };
      return run({
        kind: "setHp", hp: Math.max(0, current.vitals.currentHp - remaining),
        expected: { build: current.revisions.build, play: current.revisions.play },
      });
    }, { describe: hpText });
    if (outcome?.kind === "ok") setAmount("");
  };

  return (
    <fieldset className={styles.vitalsField}>
      <legend>Hit points</legend>
      <label htmlFor={id}>Amount</label>
      <input id={id} type="number" inputMode="numeric" min={0} step={1} value={amount} onChange={event => setAmount(event.target.value)} />
      <div className={styles.inlineActions}>
        <Button size="sm" disabled={!canHp || !value || (tempHp > 0 && !canRun(context, "setTempHp"))} onClick={() => value && void damage(value)}>
          Damage
        </Button>
        <Button size="sm" disabled={!canHp || !value || currentHp >= maxHp} onClick={() => value && void setHp(Math.min(maxHp, currentHp + value))}>
          Heal
        </Button>
        <Button size="sm" disabled={!canHp || value === undefined || value > maxHp} onClick={() => value !== undefined && void setHp(value)}>
          Set current HP
        </Button>
      </div>
      <CommandNote command={command} />
    </fieldset>
  );
}

function NumberCommandField({ label, legend, initial, max, kind }: {
  label: string; legend: string; initial: number; max: number; kind: "setTempHp" | "setExhaustion";
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const id = useId();
  const [text, setText] = useState(String(initial));
  const value = wholeNumber(text, max);
  return (
    <fieldset className={styles.vitalsField}>
      <legend>{legend}</legend>
      <label htmlFor={id}>{label}</label>
      <input id={id} type="number" inputMode="numeric" min={0} max={max} step={1} value={text} onChange={event => setText(event.target.value)} />
      <Button
        size="sm"
        disabled={!canRun(context, kind) || command.pending || value === undefined}
        onClick={() => {
          if (value === undefined) return;
          const expected = { play: sheet.revisions.play };
          void command.submit(
            kind === "setTempHp" ? { kind, hp: value, expected } : { kind, level: value, expected },
            { describe: next => kind === "setTempHp" ? `Temporary HP: ${next.vitals.tempHp}.` : `Exhaustion level ${next.vitals.exhaustion}.` },
          );
        }}
      >
        Set {legend.toLowerCase()}
      </Button>
      <CommandNote command={command} />
    </fieldset>
  );
}

const newConditionId = () => (globalThis.crypto?.randomUUID?.() ?? `condition-${Date.now()}`) as PcConditionId;

function ConditionsField() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const nameId = useId();
  const endsId = useId();
  const [name, setName] = useState("");
  const [ends, setEnds] = useState<"" | PcRestKind>("");
  const conditions = sheet.vitals.conditions;
  const allowed = canRun(context, "setConditions") && !command.pending;

  const save = (next: PcCondition[]) => command.submit(
    { kind: "setConditions", conditions: next, expected: { play: sheet.revisions.play } },
    { describe: updated => updated.vitals.conditions.length === 0 ? "No lasting conditions." : `Conditions: ${updated.vitals.conditions.map(entry => entry.name).join(", ")}.` },
  );

  return (
    <fieldset className={styles.vitalsField}>
      <legend>Lasting conditions</legend>
      {conditions.length === 0 ? <p className={styles.muted}>None</p> : (
        <ul className={styles.chipList}>
          {conditions.map(condition => (
            <li key={condition.id} className={styles.chip}>
              {condition.name}
              {condition.expiresOn && <span className={styles.muted}> · until {condition.expiresOn} rest</span>}
              <Button
                size="sm"
                variant="ghost"
                disabled={!allowed}
                onClick={() => void save(conditions.filter(entry => entry.id !== condition.id))}
              >
                Remove<span className="visually-hidden"> {condition.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.inlineFields}>
        <label htmlFor={nameId}>New condition</label>
        <input id={nameId} value={name} maxLength={PC_LIMITS.label} onChange={event => setName(event.target.value)} />
        <label htmlFor={endsId}>Ends on</label>
        <select id={endsId} value={ends} onChange={event => setEnds(event.target.value as "" | PcRestKind)}>
          <option value="">Until removed</option>
          <option value="short">Short or long rest</option>
          <option value="long">Long rest</option>
        </select>
        <Button
          size="sm"
          disabled={!allowed || !name.trim()}
          onClick={async () => {
            const added: PcCondition = { id: newConditionId(), name: name.trim(), ...(ends ? { expiresOn: ends } : {}) };
            const outcome = await save([...conditions, added]);
            if (outcome?.kind === "ok") {
              setName("");
              setEnds("");
            }
          }}
        >
          Add condition
        </Button>
      </div>
      <CommandNote command={command} />
    </fieldset>
  );
}

/** Persistent vitals editor, available only outside an encounter binding (surfaces U3). */
export function VitalsForm({ onClose }: { onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  return (
    <section className={styles.vitalsForm} aria-label="Edit vitals">
      <HitPointsField />
      <NumberCommandField legend="Temporary HP" label="Temporary HP" initial={sheet.vitals.tempHp} max={PC_LIMITS.amount} kind="setTempHp" />
      <NumberCommandField legend="Exhaustion" label="Exhaustion level" initial={sheet.vitals.exhaustion} max={PC_LIMITS.exhaustion} kind="setExhaustion" />
      <ConditionsField />
      <div className={styles.inlineActions}>
        <Button size="sm" onClick={onClose}>Done</Button>
      </div>
    </section>
  );
}
