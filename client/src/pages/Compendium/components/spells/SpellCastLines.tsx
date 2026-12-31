import React from "react";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { castStepText, spellEffectText } from "shared/domain/dnd5e/spellCastText.js";
import styles from "./SpellCard.module.css";

/** What casting the spell does, one line per step, and what it leaves. Nothing for a spell without either. */
export const SpellCastLines: React.FC<{ spell: Pick<Spell, "level" | "cast"> }> = ({ spell: { level, cast: { steps, effect } } }) => (
  (steps.length > 0 || effect) && (
    <dl className={styles.cast}>
      {steps.length > 0 && (
        <div>
          <dt>When cast</dt>
          <dd>
            <ol className={styles.castLines}>
              {steps.map((step, index) => <li key={index}>{castStepText(step, { level, effect })}</li>)}
            </ol>
          </dd>
        </div>
      )}
      {effect && <div><dt>Effect</dt><dd>{spellEffectText(effect)}</dd></div>}
    </dl>
  )
);
