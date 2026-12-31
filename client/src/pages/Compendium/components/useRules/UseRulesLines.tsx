import React from "react";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import { lastingText, stepText } from "shared/domain/dnd5e/useRulesText.js";
import styles from "../spells/SpellCard.module.css";

/** What a use does, one line per step, what it leaves, and the note for the table. Nothing for a spell without any. `level` is the spell's own. */
export const UseRulesLines: React.FC<{ rules: UseRules; owner: "spell" | "feature"; level?: number }> = ({ rules: { steps, effect, note }, owner, level = 0 }) => (
  (steps.length > 0 || effect || note) && (
    <dl className={styles.cast}>
      {steps.length > 0 && (
        <div>
          <dt>{owner === "spell" ? "When cast" : "When used"}</dt>
          <dd>
            <ol className={styles.castLines}>
              {steps.map((step, index) => <li key={index}>{stepText(step, { level, effect, owner })}</li>)}
            </ol>
          </dd>
        </div>
      )}
      {effect && <div><dt>Effect</dt><dd>{lastingText(effect, owner)}</dd></div>}
      {note && <div><dt>Note</dt><dd>{note}</dd></div>}
    </dl>
  )
);
