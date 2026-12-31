import React from "react";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { castStepText, spellEffectText } from "shared/domain/dnd5e/spellCastText.js";
import styles from "./SpellCard.module.css";

/** What casting the spell does, one line per step, what it leaves, and the note for the table. Nothing for a spell without any. */
export const SpellCastLines: React.FC<{ spell: Pick<Spell, "level" | "cast"> }> = ({ spell: { level, cast: { steps, effect, note } } }) => (
  (steps.length > 0 || effect || note) && (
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
      {note && <div><dt>Note</dt><dd>{note}</dd></div>}
    </dl>
  )
);
