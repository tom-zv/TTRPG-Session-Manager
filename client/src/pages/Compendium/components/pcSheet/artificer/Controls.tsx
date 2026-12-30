import { useState, type ReactNode } from "react";
import type { ArtificerAction, ArtificerOptions, ArtificerState, TempHpChoice } from "shared/DTO/pcSheets/artificer.js";
import type { PcFeature, PcInventoryRow, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { artificerReactionIssue } from "shared/domain/encounters/dnd5e/artificer/board.js";
import { artificerPool, flashCommandIssue, type artificerCasting, type Artificer } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { UseReaction, useNamedReaction, useReactionBlock } from "../play/ReactionUse.js";
import styles from "./Workshop.module.css";

export interface Desk {
  sheet: PcSheet;
  owner: Artificer;
  state: ArtificerState;
  casting: ReturnType<typeof artificerCasting>;
  options?: ArtificerOptions;
  quick: boolean;
  locked: boolean;
  openFeature?: (feature: PcFeature) => void;
  run: (action: ArtificerAction) => void;
}

export function poolOf(desk: Desk, key: string) {
  return artificerPool(desk.sheet, desk.owner, key);
}

export function uses(desk: Desk, key: string) {
  const pool = poolOf(desk, key);
  return pool ? `${pool.current} / ${pool.capacity} left` : "No counter in Build";
}

export function Entry({ title, meta, named, children }: { title: string; meta?: string; named?: boolean; children: ReactNode }) {
  return (
    <section className={styles.entry} aria-label={named ? title : undefined}>
      <header className={styles.line}><h3>{title}</h3>{meta && <span className={styles.hint}>{meta}</span>}</header>
      {children}
    </section>
  );
}

/** Stable ids from the current sheet only. A previous selection disappears when its subject goes away. */
export function Pick<T extends string | number>({ label, choices, value, change, prompt = "Choose one", disabled }: {
  label: string; choices: readonly (readonly [T, string])[]; value?: T; change: (value: T) => void; prompt?: string; disabled?: boolean;
}) {
  return (
    <label className={styles.input}>
      {label}
      <select value={choices.some(([id]) => id === value) ? value : ""} disabled={disabled || !choices.length}
        onChange={event => {
          const match = choices.find(([id]) => String(id) === event.target.value);
          if (match) change(match[0]);
        }}>
        {!choices.some(([id]) => id === "") && <option disabled value="">{choices.length ? prompt : "None available"}</option>}
        {choices.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>
    </label>
  );
}

export function TempHpPicker({ recipient, current, grant, value, change }: {
  recipient: string; current: number; grant: number; value?: TempHpChoice; change: (value: TempHpChoice) => void;
}) {
  return <Pick<TempHpChoice> label={`Temporary HP · ${recipient}`} value={value} change={change}
    choices={[["keep", `Keep existing ${current}`], ["replace", `Replace with new ${grant}`]]} />;
}

export const rowChoice = (row: PcInventoryRow) => [row.rowId, row.name] as const;
export const namedChoice = <T extends string,>(name: T) => [name, name] as const;

export function NumberField({ label, min = 0, max, value, change }: {
  label: string; min?: number; max: number; value?: number; change: (value?: number) => void;
}) {
  return <label className={styles.input}>{label}
    <input type="number" min={min} max={max} step={1} value={value ?? ""} inputMode={min < 0 ? "text" : "numeric"}
      onChange={event => change(event.target.value === "" ? undefined : event.target.valueAsNumber)} />
  </label>;
}

export const fits = (amount: number | undefined, min: number, max: number): amount is number =>
  amount !== undefined && Number.isInteger(amount) && amount >= min && amount <= max;

export function Check({ checked, change, children, disabled }: {
  checked: boolean; change: (value: boolean) => void; children: ReactNode; disabled?: boolean;
}) {
  return <label className={styles.check}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => change(event.target.checked)} />
    <span>{children}</span>
  </label>;
}

export function slots(desk: Desk, restore = false, other?: PcPoolId) {
  return desk.sheet.calculated.pools.filter(pool => pool.slotLevel && (pool.kind === "slot" || pool.kind === "pact") && !pool.slotFor &&
    (restore ? pool.slotLevel <= 3 && pool.spent > 0 : pool.current > Number(other === pool.id)));
}

export function SlotPicker({ desk, value, change, restore, other, label }: {
  desk: Desk; value?: PcPoolId; change: (id: PcPoolId) => void; restore?: boolean; other?: PcPoolId; label?: string;
}) {
  const options = slots(desk, restore, other);
  const choices = options.map(pool => [pool.id,
    `${pool.kind === "pact" ? "Pact " : ""}Level ${pool.slotLevel} · ${pool.current} / ${pool.capacity} left`] as const);
  return <Pick label={label ?? (restore ? "Expended slot" : "Spend a spell slot")} choices={choices} value={value} change={change} />;
}

/** On the board the marked reaction and its counter travel together, including an exception or Undo. */
export function FlashUse({ desk, action, children }: {
  desk: Desk; action: Extract<ArtificerAction, { type: "flash" }> | false; children: string;
}) {
  const feature = desk.owner.feature("Flash of Genius");
  const reaction = useNamedReaction(entry => !!feature && entry.kind !== "spell" && entry.feature?.id === feature.id);
  const { reactions } = usePcSheetAdapter();
  const blocked = useReactionBlock();
  if (!reaction || !reactions?.use || !action) {
    const issue = reaction && reactions?.use ? blocked : flashCommandIssue(desk.sheet);
    return (
      <>
        <Act desk={desk} action={!issue && action}>{children}</Act>
        {issue && <span role="status" className={styles.hint}>{issue}</span>}
      </>
    );
  }
  return (
    <>
      <span role="status">{action.target} · {action.roll} + {desk.casting.bonus} = {action.roll + desk.casting.bonus}
        {action.teleport && ` · ${action.teleport} can teleport up to 30 ft.`}</span>
      <UseReaction entry={reaction} inline />
    </>
  );
}

interface ButtonProps {
  desk: Desk; action: ArtificerAction | undefined | false; children: string; confirm?: ReactNode; danger?: boolean;
}

export function OwnerReaction(props: ButtonProps) {
  const { artificerBoard } = usePcSheetAdapter();
  const issue = useReactionBlock() ?? artificerReactionIssue(props.desk.sheet, !!artificerBoard);
  const { build, play, inventory } = props.desk.sheet.revisions;
  // A stale confirmation must not kill a replacement companion, even at the same position in the list.
  return <>
    <Act key={issue ?? `${build}/${play}/${inventory}`} {...props} action={!issue && props.action} />
    {issue && <span role="status" className={styles.hint}>{issue}</span>}
  </>;
}

export function Act({ desk, action, children, confirm, danger }: ButtonProps) {
  const [asking, setAsking] = useState<ArtificerAction>();
  return (
    <>
      <Button size="sm" variant="secondary" disabled={desk.locked || !action}
        onClick={() => { if (action && confirm) setAsking(action); else if (action) desk.run(action); }}
        onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}>
        {children}
      </Button>
      {asking && <ConfirmDialog isOpen title={children} message={confirm} confirmLabel={children} danger={danger}
        onCancel={() => setAsking(undefined)}
        onConfirm={() => { setAsking(undefined); if (!desk.locked && action) desk.run(asking); }} />}
    </>
  );
}

export function FeatureLink({ desk, name, children }: { desk: Desk; name: string; children: string }) {
  const feature = desk.owner.feature(name);
  return desk.openFeature && feature ?
    <Button size="sm" variant="ghost" onClick={() => desk.openFeature?.(feature)}>{children}</Button> : null;
}
