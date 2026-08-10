import { useEffect, useRef, type ReactNode } from "react";
import { FiMinus, FiPlus } from "react-icons/fi";
import type { PcInventoryRowId, PcPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./PlayTab.module.css";

export type CounterValue = { current: number; capacity: number };

/** How a counter reads its value and builds its commands from the current canonical sheet. */
export type CounterBinding = {
  read: (sheet: PcSheet) => CounterValue | undefined;
  spend?: (sheet: PcSheet) => PcSheetCommand;
  restore?: (sheet: PcSheet) => PcSheetCommand;
};

export type ResourceCounterProps = CounterBinding & {
  /** The resource's name, used in button names and announcements ("Spend one Magical Cunning use"). */
  label: string;
  /** Shown under the name, e.g. the recovery rule. */
  detail?: ReactNode;
  /** Hides the visible name when the surrounding row already shows it. */
  hideLabel?: boolean;
};

/** A spell slot, Pact Magic, Hit Dice or feature pool, by its stable pool ID. */
export function poolCounter(poolId: PcPoolId): CounterBinding {
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
  return {
    read: sheet => sheet.calculated.pools.find(pool => pool.id === poolId),
    spend: sheet => ({ kind: "spendPool", poolId, amount: 1, expected: expected(sheet) }),
    restore: sheet => ({ kind: "restorePool", poolId, amount: 1, expected: expected(sheet) }),
  };
}

/** Charges on one carried copy, by its stable row ID. */
export function chargeCounter(rowId: PcInventoryRowId): CounterBinding {
  const read = (sheet: PcSheet) => {
    const charges = sheet.inventory.items.find(item => item.rowId === rowId)?.copy?.charges;
    return charges ? { current: charges.current, capacity: charges.max } : undefined;
  };
  return {
    read,
    spend: sheet => ({ kind: "spendCharge", rowId, amount: 1, expected: { inventory: sheet.inventory.revision } }),
    restore: sheet => ({
      kind: "setCharges", rowId, current: Math.min((read(sheet)?.current ?? 0) + 1, read(sheet)?.capacity ?? 0),
      expected: { inventory: sheet.inventory.revision },
    }),
  };
}

export const describeCounter = (label: string, value: CounterValue | undefined) =>
  value ? `${label}: ${value.current} of ${value.capacity} left.` : `${label} is no longer available.`;

/**
 * Current/capacity with −/+ (surfaces U11). The displayed value always comes from the canonical
 * sheet; buttons are disabled at bounds, while pending and without the capability.
 */
export function ResourceCounter({ label, detail, hideLabel, read, spend, restore }: ResourceCounterProps) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const spendRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const intended = useRef<{ which: "spend" | "restore"; playRevision: number } | null>(null);
  const value = read(sheet);

  const spendCommand = spend?.(sheet);
  const restoreCommand = restore?.(sheet);
  const canSpend = !!value && !!spendCommand && canRun(context, spendCommand.kind) && value.current > 0 && !command.blocked;
  const canRestore = !!value && !!restoreCommand && canRun(context, restoreCommand.kind) && value.current < value.capacity && !command.blocked;

  // Keep focus on the counter when the pressed button becomes disabled (prototype behaviour).
  // Retain intent until the canonical play revision (or an error note) actually arrives in render,
  // so a button that disables one tick after `pending` clears still hands focus to its sibling.
  useEffect(() => {
    if (command.pending || !intended.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== spendRef.current && active !== restoreRef.current) {
      intended.current = null;
      return;
    }
    const order = intended.current.which === "spend" ? [spendRef, restoreRef] : [restoreRef, spendRef];
    order.find(ref => ref.current && !ref.current.disabled)?.current?.focus();
    if (sheet.revisions.play !== intended.current.playRevision || command.note !== null) {
      intended.current = null;
    }
  }, [command.pending, command.note, canSpend, canRestore, sheet.revisions.play]);

  const send = (which: "spend" | "restore", build: CounterBinding["spend"]) => {
    if (!build) return;
    intended.current = { which, playRevision: sheet.revisions.play };
    const summary = (next: PcSheet) => describeCounter(label, read(next));
    void command.submit(build(sheet), { describe: summary, current: summary, rebuild: build, optimistic: true });
  };

  return (
    <div className={styles.counterRow}>
      {!hideLabel && (
        <div className={styles.counterLabel}>
          <span>{label}</span>
          {detail && <span className={styles.muted}>{detail}</span>}
        </div>
      )}
      <div className={styles.counter} aria-busy={command.pending || undefined}>
        {spend && (
          <button
            ref={spendRef}
            type="button"
            className={styles.counterButton}
            aria-label={`Spend one ${label} use`}
            disabled={!canSpend}
            onClick={() => send("spend", spend)}
          >
            <FiMinus aria-hidden="true" />
          </button>
        )}
        <output className={styles.counterValue} aria-label={`${label} remaining`}>
          {value ? `${value.current} / ${value.capacity}` : "—"}
        </output>
        {restore && (
          <button
            ref={restoreRef}
            type="button"
            className={styles.counterButton}
            aria-label={`Restore one ${label} use`}
            disabled={!canRestore}
            onClick={() => send("restore", restore)}
          >
            <FiPlus aria-hidden="true" />
          </button>
        )}
      </div>
      <CommandNote command={command} />
    </div>
  );
}
