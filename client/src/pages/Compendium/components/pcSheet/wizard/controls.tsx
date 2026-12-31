import { useState, type ReactNode } from "react";
import type { PcClass, PcPoolId, PcPoolView, PcSheet, PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardAction, WizardBookAction, WizardState, WizardVolumeAction } from "shared/DTO/pcSheets/wizard.js";
import type { WizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { type WizardCounter, wizardSlots } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { Button } from "src/components/Button/Button.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import styles from "./Wizard.module.css";

export type WizardPanel = {
  sheet: PcSheet;
  exchange?: PcSpellId;
  entry: PcClass;
  spells: PcSpellView[];
  state: WizardState;
  has: (key: WizardFeature) => boolean;
  pool: (key: WizardCounter) => PcPoolView | undefined;
  run: (action: WizardAction, description: string) => Promise<boolean>;
  write: (action: WizardBookAction, description: string) => Promise<boolean>;
  volume: (rowId: string, action: WizardVolumeAction, description: string) => Promise<boolean>;
  canWrite: boolean;
  locked: boolean;
  intelligence: number;
  dc: number;
};

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className={styles.group}><legend>{title}</legend>{children}</fieldset>;
}

export function Check({ checked, onChange, children, disabled }: {
  checked: boolean; onChange: (value: boolean) => void; children: ReactNode; disabled?: boolean;
}) {
  return <label className={styles.check}>
    <input type="checkbox" disabled={disabled} checked={checked} onChange={event => onChange(event.target.checked)} />
    <span>{children}</span>
  </label>;
}

export function NumberField({ label, value, onChange, min = 0, max = 9999 }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number;
}) {
  return <label className={styles.numeric}>
    {label}
    <input type="number" min={min} max={max} step={1} value={Number.isFinite(value) ? value : ""}
      onChange={event => onChange(event.target.valueAsNumber)} />
  </label>;
}

export const signed = (value: number) => (value >= 0 ? "+" : "") + value;

/** The price is paid on the feature's own counter. */
export const usesLeft = (pool: PcPoolView | undefined) => pool ? " · " + pool.current + " / " + pool.capacity : "";

export const slotText = (pool: PcPoolView) => (pool.kind === "pact" ? "Pact " : "") + "Level " + pool.slotLevel + " · " + pool.current + " left";

export function PaySlot({ panel, minimum, label, action, amount }: {
  panel: WizardPanel; minimum: number; label: string; action: (id: PcPoolId) => WizardAction; amount?: (level: number) => string;
}) {
  const [id, choose] = useState("");
  const available = wizardSlots(panel.sheet, minimum).filter(pool => pool.current > 0);
  const slot = available.find(pool => pool.id === id) ?? available[0];
  if (!slot) return <p>No level {minimum}+ slot available for {label}.</p>;
  const result = amount?.(slot.slotLevel!);
  return <div className={styles.row}>
    <label className={styles.field}>Spell slot for {label}
      <select value={slot.id} onChange={event => choose(event.target.value)}>
        {available.map(pool => <option key={pool.id} value={pool.id}>{slotText(pool)}</option>)}
      </select>
    </label>
    <Button disabled={panel.locked} onKeyDown={ignoreHeldEnter}
      onClick={() => void panel.run(action(slot.id), label + " · " + (result ?? "level " + slot.slotLevel + " slot used"))}>
      {label}{result && " · " + result}
    </Button>
  </div>;
}
