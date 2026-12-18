import React, { useId, useRef, useState } from "react";
import { FiChevronDown } from "react-icons/fi";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import { Popover } from "src/components/Popover/Popover.js";
import styles from "./TurnDock.module.css";

type TurnDockProps = {
  currentRound: number;
  activeEntityName: string;
  nextEntityName?: string;
  correction?: React.ReactNode;
  /** Absent on a read-only board: no turn control is shown. */
  onNextTurn?: (() => void) | {
    request: () => void;
    open: boolean;
    confirm: () => void;
    cancel: () => void;
  };
  retry?: () => void;
  disabled: boolean;
  canMutate: boolean;
  sourceSelector?: SourceSelectorProps & { scope: string };
};

export const TurnDock: React.FC<TurnDockProps> = ({
  currentRound,
  activeEntityName,
  nextEntityName,
  correction,
  onNextTurn,
  retry,
  disabled,
  canMutate,
  sourceSelector,
}) => {
  return (
    <div className={styles.turnDock}>
      <div className={styles.turnInfoColumn}>
        <span className={styles.roundBadge}>Round {currentRound}</span>
        <span className={styles.turnContext} title={activeEntityName}>Current turn: {activeEntityName}</span>
        {nextEntityName && <span className={styles.turnContext} title={nextEntityName}>Next: {nextEntityName}</span>}
        {sourceSelector && <SourceSelector key={sourceSelector.scope} {...sourceSelector} />}
      </div>
      {correction}
      {onNextTurn && (
        <button
          className={styles.nextTurnButton}
          onClick={retry ?? (typeof onNextTurn === "function" ? onNextTurn : onNextTurn.request)}
          disabled={disabled && !retry}
          aria-keyshortcuts={canMutate ? "t" : undefined}
          title={retry ? "Reload turn information" : canMutate ? "Advance to the next turn (t)" : "End your turn"}
        >
          <span>{retry ? "Retry loading turn" : canMutate ? "Next Turn" : "End My Turn"}</span>
          {canMutate && !disabled && <KeyHint keys={["T"]} variant="button" />}
        </button>
      )}
      {typeof onNextTurn === "object" && !disabled && !retry && (
        <ConfirmDialog
          isOpen={onNextTurn.open}
          title="Defer pending saves?"
          message="These saves will stay open for later. Advance to the next turn?"
          confirmLabel="Defer and advance"
          onConfirm={onNextTurn.confirm}
          onCancel={onNextTurn.cancel}
        />
      )}
    </div>
  );
};
export type SourceOption = { key: string; label: string; source: CombatEventSource };

type SourceSelectorProps = {
  label: string;
  options: SourceOption[];
  selectedKey: string;
  onSelect: (key: string) => void;
};

const SourceSelector = ({ label, options, selectedKey, onSelect }: SourceSelectorProps) => {
  const id = useId();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={styles.sourcePill}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={`Acting as: ${label}`}
        onClick={() => setOpen(!open)}
      >
        <span>Acting as: {label}</span>
        <FiChevronDown aria-hidden="true" />
      </button>
      {open && (
        <Popover id={id} label="Choose acting combatant" anchorRef={anchorRef} onClose={() => setOpen(false)}>
          <div className={styles.sourceOptions} role="group" aria-label="Action source">
            {options.map((option) => (
              <button
                key={option.key}
                type="button"
                className={styles.sourceOption}
                aria-pressed={option.key === selectedKey}
                ref={option.key === selectedKey ? (button) => button?.focus() : undefined}
                onClick={() => {
                  onSelect(option.key);
                  setOpen(false);
                  anchorRef.current?.focus();
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
};
