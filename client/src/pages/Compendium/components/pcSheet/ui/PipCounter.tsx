import { useEffect, useRef } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { describeCounter, ResourceCounter, type ResourceCounterProps } from "../play/ResourceCounter.js";
import { useCommand } from "../useCommand.js";
import styles from "./SheetPrimitives.module.css";

type PipCounterProps = ResourceCounterProps & {
  maxPips?: number;
  /** Name over detail on the left, pips on the right. */
  inline?: boolean;
  /** One quiet line: the recharge detail is left out and the pips sit together at the end. */
  compact?: boolean;
};

export function PipCounter({ maxPips = 8, inline = false, compact = false, ...props }: PipCounterProps) {
  const { label, detail, hideLabel, read, spend, restore } = props;
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const controls = useRef<HTMLDivElement>(null);
  const intended = useRef<{ button: HTMLButtonElement; index: number; sheet: PcSheet } | null>(null);
  const value = read(sheet);
  const showPips = value && !value.unlimited && value.capacity > 0 && value.capacity <= maxPips;
  const spendCommand = showPips ? spend?.(sheet) : undefined;
  const restoreCommand = showPips ? restore?.(sheet) : undefined;
  const canSpend = !!spendCommand && canRun(context, spendCommand.kind) && !command.blocked;
  const canRestore = !!restoreCommand && canRun(context, restoreCommand.kind) && !command.blocked;

  // Pending disables the native buttons. Restore focus after settlement, even if the canonical
  // sheet arrives after the lock clears or a change in capacity switches to the stepper.
  useEffect(() => {
    const intent = intended.current;
    if (!intent || command.blocked || !controls.current) return;
    const active = document.activeElement;
    if (active !== document.body && active !== intent.button) {
      intended.current = null;
      return;
    }
    const buttons = [...controls.current.querySelectorAll("button")];
    const pressed = showPips ? buttons[intent.index] : undefined;
    const target = pressed && !pressed.disabled ? pressed : buttons.find(button => !button.disabled);
    (target ?? controls.current).focus();
    if (sheet !== intent.sheet || command.note) intended.current = null;
  }, [command.blocked, command.note, sheet, showPips]);

  const send = (button: HTMLButtonElement, index: number, build: ResourceCounterProps["spend"]) => {
    if (!build) return;
    intended.current = { button, index, sheet };
    const summary = (next: PcSheet) => describeCounter(label, read(next));
    void command.submit(build(sheet), { describe: summary, current: summary, rebuild: build, optimistic: true });
  };

  return (
    <div className={styles.pipCounter} data-inline={inline || undefined} data-compact={compact || undefined}>
      <div ref={controls} className={styles.pipGroup} role="group" aria-label={label} tabIndex={-1}>
        {showPips ? (
          <>
            {!hideLabel && (
              <div className={styles.pipLabel}>
                <span>{label}</span>
                {detail && <span className={styles.pipDetail}>{detail}</span>}
              </div>
            )}
            <div className={styles.pipControls} aria-busy={command.pending || undefined}>
              {Array.from({ length: value.capacity }, (_, index) => {
                const filled = index < value.current;
                return (
                  <button
                    key={index}
                    type="button"
                    className={styles.pipButton}
                    data-filled={filled}
                    aria-label={`${filled ? "Spend" : "Restore"} one ${label} use (pip ${index + 1})`}
                    disabled={filled ? !canSpend : !canRestore}
                    onClick={event => send(event.currentTarget, index, filled ? spend : restore)}
                  >
                    <span className={styles.pip} aria-hidden="true" />
                  </button>
                );
              })}
              <output className={styles.pipValue} aria-label={`${label} remaining`}>
                {value.current} / {value.capacity}
              </output>
            </div>
          </>
        ) : <ResourceCounter {...props} />}
      </div>
      <CommandNote command={command} />
    </div>
  );
}
