import { createContext, useContext, useState, type ReactNode } from "react";
import type { PcDruidAction, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPoolView, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { planDruid } from "shared/domain/encounters/dnd5e/pcDruid/commands.js";
import { shapechangerNeedsBoard } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { INNERVATE_SLOT, type PcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useReactionBlock } from "../play/ReactionUse.js";
import type { CommandState } from "../useCommand.js";
import styles from "./Druid.module.css";

export type Desk = {
  sheet: PcSheet;
  druid: PcDruid;
  state: PcDruidPlay;
  command: CommandState;
  wisdom: number;
  attack: number;
  dc: number;
  pool(key: string): PcPoolView | undefined;
  announce(message: string): void;
};

export const DruidContext = createContext<Desk | null>(null);

export function useDruid() {
  const desk = useContext(DruidContext);
  if (!desk) throw new Error("Open the Druid actions first.");
  return desk;
}

export function Pool({ name }: { name: string }) {
  const { pool } = useDruid();
  const held = pool(name);
  return held && <span className={styles.count}>{held.current} / {held.capacity} left</span>;
}

export function Use({ action, children, result, primary, after, disabled }: {
  action: PcDruidAction;
  children: string;
  result?: string;
  primary?: boolean;
  after?: () => void;
  disabled?: boolean;
}) {
  const { sheet, command, announce } = useDruid();
  const { context, druidBoard, reactions } = usePcSheetAdapter();
  // The server resolves new snapshots under the same scope as this picker. All other prices have local previews.
  const plan = "beastId" in action || action.kind === "summons" ? undefined : planDruid(sheet, action, { druidLive: true });
  const vitals = plan && "change" in plan ? plan.change.druidVitals : undefined;
  const board = shapechangerNeedsBoard(sheet, action) || !!vitals;
  const reactionIssue = useReactionBlock(!!vitals?.reaction);
  const reason = plan && "issue" in plan && plan.issue.kind === "conflict" ? plan.issue.message
    : board && !druidBoard ? "Open this character on the live board to update HP or use a reaction." : reactionIssue;
  const blocked = disabled || !!reason || !canRun(context, "druid") || command.locked || (board && reactions?.locked);
  const send = async () => {
    if (blocked) return;
    const { build, play } = sheet.revisions;
    const answer = await command.submit({ kind: "druid", action, expected: { build, play } },
      { describe: () => result ?? children });
    if (answer?.kind === "ok") {
      announce(result ?? children);
      after?.();
    }
  };
  return (
    <div className={styles.use}>
      <Button type="button" size="sm" variant={primary ? "primary" : "secondary"} disabled={!!blocked}
        onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
        onClick={() => void send()}>{children}</Button>
      {reason && !disabled && <small>{reason}</small>}
    </div>
  );
}

export function SlotChoice({ label, min = 1, spell, children }: {
  label: string;
  min?: number;
  spell?: PcSpellId;
  children(slot: PcPoolView): ReactNode;
}) {
  const { sheet } = useDruid();
  const [pick, setPick] = useState<string>();
  const slots = sheet.calculated.pools.filter(slot => slot.current && (slot.slotLevel ?? 0) >= min
    && (slot.id === INNERVATE_SLOT ? spell && slot.slotFor?.includes(spell) : slot.kind === "slot" || slot.kind === "pact"));
  const chosen = slots.find(slot => slot.id === pick) ?? slots[0];
  if (!chosen) return <p className={styles.note}>{label} needs an available level {min}+ slot.</p>;
  return (
    <div className={styles.row}>
      <label className={styles.field}>{label}
        <select value={chosen.id} onChange={event => setPick(event.target.value)}>
          {slots.map(slot => <option key={slot.id} value={slot.id}>
            {slot.id === INNERVATE_SLOT ? slot.label : `${slot.kind === "pact" ? "Pact" : "Slot"} ${slot.slotLevel}`} · {slot.current} left
          </option>)}
        </select>
      </label>
      {children(chosen)}
    </div>
  );
}

export function TempChoice({ amount, children }: {
  amount: number;
  children(keepTemp: true | undefined): ReactNode;
}) {
  const { sheet: { vitals } } = useDruid();
  const [keep, setKeep] = useState<boolean>();
  const keeping = vitals.tempHp > 0 && (keep ?? vitals.tempHp > amount);
  return (
    <>
      {vitals.tempHp > 0 && <label className={styles.check}>
        <input type="checkbox" checked={keeping} onChange={event => setKeep(event.target.checked)} />
        Keep {vitals.tempHp} temporary HP instead of taking {amount}
      </label>}
      {children(keeping ? true : undefined)}
    </>
  );
}

type HpAction = Extract<PcDruidAction, { hp: number }>;
export function CompanionHealth({ name, hp, max, update }: {
  name: string; hp: number; max: number; update(hp: number): HpAction;
}) {
  const [value, setValue] = useState("");
  const next = Number(value);
  const valid = value !== "" && Number.isInteger(next) && next >= 0 && next <= max && next !== hp;
  return <div className={styles.row}>
    <label className={styles.field}>{name} HP · {hp} / {max}
      <input type="number" inputMode="numeric" placeholder={String(hp)} min={0} max={max}
        value={value} onChange={event => setValue(event.target.value)} />
    </label>
    <Use action={update(next)} disabled={!valid} result={`${name} has ${next} HP.`} after={() => setValue("")}>
      {valid && !next ? "Reduce to 0 HP" : "Set HP"}
    </Use>
  </div>;
}
