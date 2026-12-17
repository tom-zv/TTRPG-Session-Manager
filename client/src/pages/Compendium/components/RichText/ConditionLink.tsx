import React, { useId } from "react";
import type { VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { conditionCode, CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { ReferencePreview } from "./ReferencePreview.js";
import styles from "./RecordPreview.module.css";

type ConditionTerm = Pick<VocabularyTerm, "code" | "label" | "builtIn">;

/** A condition mention with a short reminder (see ReferencePreview). */
export const ConditionLink: React.FC<{ term: ConditionTerm; children: React.ReactNode }> = ({ term, children }) => (
  <ReferencePreview
    label={term.label}
    closeLabel="Close condition preview"
    prefetch={() => undefined}
    preview={<ConditionPreview term={term} />}
  >
    {children}
  </ReferencePreview>
);

const ConditionPreview: React.FC<{ term: ConditionTerm }> = ({ term }) => {
  const headingId = useId();
  const code = term.builtIn ? conditionCode(term.code) : undefined;
  return (
    <article className={styles.preview} aria-labelledby={headingId}>
      <header>
        <h3 id={headingId} className={styles.name}>
          {code && <ConditionIcon code={code} size={40} decorative />}
          {term.label}
        </h3>
        <p className={styles.subtitle}>{term.builtIn ? "Condition" : "Custom condition"}</p>
      </header>
      {code && <p className={styles.facts}>{CONDITION_REMINDERS[code]}</p>}
    </article>
  );
};
