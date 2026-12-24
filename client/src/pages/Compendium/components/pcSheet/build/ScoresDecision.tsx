import { useId } from "react";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { PC_POINT_BUY_BUDGET, PC_POINT_BUY_MAX, PC_POINT_BUY_MIN, PC_STANDARD_ARRAY, pointBuyCost } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { formatSignedNumber } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import {
  arrayChoices, assignScore, MANUAL_SCORE, pointBuyLeft, switchMethod, type ScoreMethod, type Scores, type ScoresDraft,
} from "./scores.js";
import styles from "./OriginStop.module.css";

const ABILITY_NAMES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
const METHODS: { method: ScoreMethod; label: string }[] = [
  { method: "array", label: "Standard array" },
  { method: "pointBuy", label: "Point buy" },
  { method: "manual", label: "Rolled or given" },
];
const POINT_BUY_SCORES = Array.from({ length: PC_POINT_BUY_MAX - PC_POINT_BUY_MIN + 1 }, (_, index) => PC_POINT_BUY_MIN + index);

type ScoresDecisionProps = {
  draft: ScoresDraft;
  onDraft: (draft: ScoresDraft) => void;
  /** Every increase the scores get on top of the base: held ones and those ticked at this stop. */
  increases: Scores;
  /** Names the increases column ("Acolyte", "Increases"). */
  increasesLabel: string;
  disabled?: boolean;
};

/**
 * One control for the base scores with three methods (design §3.2, J1 step 6). Increases sit in their
 * own column, so the final score and modifier follow as scores are placed. Changing the method keeps
 * what still fits.
 */
export function ScoresDecision({ draft, onDraft, increases, increasesLabel, disabled = false }: ScoresDecisionProps) {
  const hintId = useId();
  const left = pointBuyLeft(draft);
  const hint = draft.method === "array" ? `Place ${PC_STANDARD_ARRAY.join(", ")}, each once.`
    : draft.method === "pointBuy" ? `${left} of ${PC_POINT_BUY_BUDGET} points left. Scores are ${PC_POINT_BUY_MIN} to ${PC_POINT_BUY_MAX}.`
      : `Type each score from ${MANUAL_SCORE.min} to ${MANUAL_SCORE.max}.`;
  const set = (ability: PcAbility, text: string) => {
    const value = text.trim() === "" ? undefined : Number(text);
    onDraft(assignScore(draft, ability, value));
  };

  return (
    <div className={styles.scores}>
      <div role="group" aria-label="Method" className={styles.segmented}>
        {METHODS.map(({ method, label }) => (
          <button
            key={method}
            type="button"
            className={styles.segment}
            aria-pressed={draft.method === method}
            disabled={disabled}
            onClick={() => onDraft(switchMethod(draft, method))}
          >
            {label}
          </button>
        ))}
      </div>
      <p id={hintId} className={styles.muted} aria-live="polite">{hint}</p>
      <div className={styles.scoreTable}>
        <div className={styles.scoreHead} aria-hidden="true">
          <span />
          <span>Base</span>
          <span>{increasesLabel}</span>
          <span>Final</span>
          <span>Mod</span>
        </div>
        {ABILITY_KEYS.map(ability => {
          const name = ABILITY_NAMES[ability];
          const base = draft.base[ability];
          const final = base === undefined ? undefined : Math.min(30, Math.max(1, base + increases[ability]));
          return (
            <div key={ability} className={styles.scoreRow} role="group" aria-label={name}>
              <span className={styles.scoreName} title={name}>{ability.toUpperCase()}</span>
              {draft.method === "manual" ? (
                <input
                  className={styles.scoreInput}
                  type="number"
                  inputMode="numeric"
                  min={MANUAL_SCORE.min}
                  max={MANUAL_SCORE.max}
                  aria-label={`${name} base`}
                  aria-describedby={hintId}
                  disabled={disabled}
                  value={base ?? ""}
                  onChange={event => set(ability, event.target.value)}
                />
              ) : (
                <select
                  className={styles.scoreInput}
                  aria-label={`${name} base`}
                  aria-describedby={hintId}
                  disabled={disabled}
                  value={base ?? ""}
                  onChange={event => set(ability, event.target.value)}
                >
                  {draft.method === "array" && <option value="">—</option>}
                  {draft.method === "array"
                    ? arrayChoices(draft, ability).map(value => <option key={value} value={value}>{value}</option>)
                    : POINT_BUY_SCORES.map(value => {
                      const extra = (pointBuyCost(value) ?? 0) - (pointBuyCost(base ?? PC_POINT_BUY_MIN) ?? 0);
                      return <option key={value} value={value} disabled={extra > left}>{value} ({pointBuyCost(value)} pt)</option>;
                    })}
                </select>
              )}
              <span className={styles.scoreIncrease}>{increases[ability] ? formatSignedNumber(increases[ability]) : "—"}</span>
              <strong className={styles.scoreFinal} aria-label={`${name} final ${final ?? "not placed"}`}>{final ?? "—"}</strong>
              <span className={styles.scoreModifier}>{final === undefined ? "—" : formatSignedNumber(scoreModifier(final))}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
