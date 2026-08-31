import React, { useId } from "react";
import type { VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { ReferencePreview } from "./ReferencePreview.js";
import styles from "./RecordPreview.module.css";

/** Short reminders for the built-in conditions, worded to hold in both editions. A custom condition has only its name. */
const CONDITION_REMINDERS: Readonly<Record<string, string>> = {
  blinded: "Cannot see and fails any check that needs sight. Attacks against it have advantage; its own have disadvantage.",
  charmed: "Cannot attack or target the charmer with harmful abilities or magic. The charmer has advantage on social checks against it.",
  deafened: "Cannot hear and fails any check that needs hearing.",
  exhaustion: "Comes in levels that add up, each with a worse penalty. The sixth level kills.",
  frightened: "Disadvantage on ability checks and attacks while it can see the source of its fear. Cannot willingly move closer to it.",
  grappled: "Its speed is 0 and cannot increase. Disadvantage on attacks against anyone but the grappler (2024). Ends if the grappler is incapacitated or is moved out of reach.",
  incapacitated: "Cannot take actions or reactions. Concentration ends.",
  invisible: "Cannot be seen without magic or a special sense. Attacks against it have disadvantage; its own have advantage.",
  paralyzed: "Incapacitated, and cannot move or speak. Fails Strength and Dexterity saves. Attacks against it have advantage, and a hit from within 5 feet is a critical hit.",
  petrified: "Turned to a solid substance: incapacitated, cannot move or speak, and resists all damage. Fails Strength and Dexterity saves. Attacks against it have advantage.",
  poisoned: "Disadvantage on attacks and ability checks.",
  prone: "Can only crawl or stand up, which costs half its speed. Its attacks have disadvantage. Attacks against it have advantage from within 5 feet and disadvantage from farther away.",
  restrained: "Its speed is 0. Attacks against it have advantage; its own attacks and its Dexterity saves have disadvantage.",
  stunned: "Incapacitated. Fails Strength and Dexterity saves. Attacks against it have advantage.",
  unconscious: "Incapacitated, prone and unaware, and drops what it holds. Fails Strength and Dexterity saves. Attacks against it have advantage, and a hit from within 5 feet is a critical hit.",
};

/** A condition mention with a short reminder (see ReferencePreview). */
export const ConditionLink: React.FC<{ term: VocabularyTerm; children: React.ReactNode }> = ({ term, children }) => (
  <ReferencePreview
    label={term.label}
    closeLabel="Close condition preview"
    prefetch={() => undefined}
    preview={<ConditionPreview term={term} />}
  >
    {children}
  </ReferencePreview>
);

const ConditionPreview: React.FC<{ term: VocabularyTerm }> = ({ term }) => {
  const headingId = useId();
  const reminder = term.builtIn ? CONDITION_REMINDERS[term.code] : undefined;
  return (
    <article className={styles.preview} aria-labelledby={headingId}>
      <header>
        <h3 id={headingId} className={styles.name}>{term.label}</h3>
        <p className={styles.subtitle}>{term.builtIn ? "Condition" : "Custom condition"}</p>
      </header>
      {reminder && <p className={styles.facts}>{reminder}</p>}
    </article>
  );
};
