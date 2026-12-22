import React, { useContext, useEffect, useId, useRef, useState } from "react";
import { GiHeartBeats } from "react-icons/gi";
import { NumberStepper } from "src/components/FormControls/index.js";
import { NO_ANSWER_NOTICE } from "src/pages/EncounterManager/hooks/useGenericLiveEncounter.js";
import { EffectBoard } from "../Effects/useEffectPicker.js";
import { useEscapeWithin } from "src/pages/EncounterManager/hooks/useEscapeWithin.js";
import styles from "./DnD5eEntityRow.module.css";

const MAX_HP = 9999;

type RestoreFromGraveControlProps = {
  entityName: string;
  maxHp: number;
  /** When a combatant with two turns acts again, and why. */
  returning?: { first: string; why: string } | null;
  /** Resolves whether the server accepted it. */
  onRestore: (hp: number) => Promise<boolean>;
  onRestored: () => void;
  onCancel: () => void;
};

function parseHp(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const hp = Number(trimmed);
  return hp <= MAX_HP ? hp : null;
}

/** Inline HP picker shown in a grave row. Replaces the old `window.prompt`. */
export const RestoreFromGraveControl: React.FC<RestoreFromGraveControlProps> = ({
  entityName,
  maxHp,
  returning,
  onRestore,
  onRestored,
  onCancel,
}) => {
  const board = useContext(EffectBoard);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"refused" | "unanswered">();
  const [value, setValue] = useState("1");
  const [submitted, setSubmitted] = useState(false);
  const containerRef = useRef<HTMLFormElement>(null);
  const hintId = useId();
  useEscapeWithin(containerRef, onCancel);

  useEffect(() => {
    const input = containerRef.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, []);

  const hp = parseHp(value);
  const showError = submitted && hp === null;
  const presets = [
    { label: "0", value: 0 },
    { label: "1", value: 1 },
    { label: "Half", value: Math.max(1, Math.ceil(maxHp / 2)) },
    { label: "Full", value: maxHp },
  ];

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (hp === null || busy) return;
    setBusy(true);
    setFailed(undefined);
    const accepted = await onRestore(hp);
    setBusy(false);
    if (accepted) onRestored();
    else setFailed(board?.lastSendUnconfirmed() ? "unanswered" : "refused");
  };

  return (
    <form
      ref={containerRef}
      className={styles.restoreControl}
      onSubmit={event => void handleSubmit(event)}
      aria-label={`Restore ${entityName} to initiative`}
    >
      <div className={styles.restoreField}>
        <span className={styles.statLabel}>Return with</span>
        <div className={styles.restoreInputRow}>
          <NumberStepper
            value={value}
            onChange={(next) => {
              setValue(next);
              setSubmitted(false);
            }}
            min={0}
            max={MAX_HP}
            className={styles.restoreStepper}
            aria-label={`${entityName} HP on restore`}
            aria-describedby={hintId}
            aria-invalid={showError}
          />
          <span className={styles.restoreUnit}>HP</span>
          <div className={styles.restorePresets} role="group" aria-label="HP presets">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`${styles.presetChip}${hp === preset.value ? ` ${styles.presetChipActive}` : ""}`}
                onClick={() => {
                  setValue(String(preset.value));
                  setSubmitted(false);
                }}
                title={`${preset.value} HP`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <span id={hintId} className={`${styles.restoreHint}${showError ? ` ${styles.restoreHintError}` : ""}`} role={showError ? "alert" : undefined}>
          {showError
            ? `Enter a whole number from 0 to ${MAX_HP}.`
            : hp !== null && hp > maxHp
              ? `Raises max HP to ${hp}.`
              : hp === 0
                ? "Returns at 0 HP; death saves are kept."
                : `Max HP ${maxHp}.`}
        </span>
        {returning && <p className={styles.restoreTurns} aria-live="polite"><strong>{returning.first}</strong>
          {returning.why} Both scores are kept.</p>}
        {failed && <p role="alert" className={`${styles.restoreHint} ${styles.restoreHintError}`}>{failed === "unanswered" ? NO_ANSWER_NOTICE
          : returning ? "Nothing was restored. The board may have changed: check when it acts and restore again." : "Nothing was restored. Check the board and try again."}</p>}
      </div>
      <div className={styles.restoreButtons}>
        <button type="submit" className={`${styles.actionButton} ${styles.restoreButton}`} disabled={busy}>
          <GiHeartBeats aria-hidden="true" />
          Restore
        </button>
        <button type="button" className={`${styles.actionButton} ${styles.actionButtonGhost}`} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};
