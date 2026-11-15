import { useId, useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { ChipChooser, type Chip } from "../features/choosers/ChipChooser.js";
import styles from "./OriginStop.module.css";

// The Origin stop's languages (N11): a chooser like the tool one. Common is held; the 2024 rules add two
// standard languages of the player's choice; a typed name comes last, for a language the lists lack.

export const COMMON = "Common";
/** The standard languages besides Common, by the rules of each edition. */
const STANDARD: Record<"2024" | "2014", string[]> = {
  "2024": ["Common Sign Language", "Draconic", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"],
  "2014": ["Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"],
};
/** How many standard languages the 2024 rules let a character choose. */
export const STANDARD_PICKS = 2;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const has = (list: readonly string[], name: string) => list.some(entry => same(entry, name));

/**
 * What the row says of the languages: every one the character will know, and under the 2024 rules whether the
 * two of the player's choice are chosen (Common and those an origin gives are not theirs to choose).
 */
export function languagesAnswer(own: readonly string[], given: readonly string[], rules: "2024" | "2014"): { shown: string[]; picks: string[]; done: boolean } {
  const shown = [...own, ...given.filter(name => !has(own, name))];
  const picks = own.filter(name => !same(name, COMMON) && !has(given, name));
  return { shown, picks, done: rules === "2024" ? picks.length >= STANDARD_PICKS : shown.length > 0 };
}

type LanguagesChooserProps = {
  /** The list as it will be saved. */
  own: readonly string[];
  /** Languages this stop's background or species give: known, not chosen. */
  given: readonly string[];
  rules: "2024" | "2014";
  onChange: (list: string[]) => void;
  disabled?: boolean;
};

/** Common held, the standard languages as chips, then a typed name. */
export function LanguagesChooser({ own, given, rules, onChange, disabled }: LanguagesChooserProps) {
  const id = useId();
  const [text, setText] = useState("");
  const { picks } = languagesAnswer(own, given, rules);
  const known = [COMMON, ...given];
  const names = [...STANDARD[rules], ...picks.filter(name => !has(STANDARD[rules], name))];
  const chips: Chip[] = [COMMON, ...names.filter(name => !same(name, COMMON))].map(name => ({
    pick: { key: name.toLowerCase(), label: name },
    ...(has(known, name) ? { held: "Known" } : {}),
  }));
  // Under the 2014 rules the list is the player's own: as many as they know.
  const count = rules === "2024" ? Math.max(STANDARD_PICKS, picks.length) : names.length;
  const save = (next: readonly string[]) => onChange([COMMON, ...next.filter(name => !same(name, COMMON) && !has(given, name))]);
  const add = () => {
    const name = text.trim();
    if (!name || has(known, name) || has(picks, name)) return;
    save([...picks, name]);
    setText("");
  };
  return (
    <div className={styles.languages}>
      <ChipChooser
        label={rules === "2024" ? "Standard languages" : "Languages"}
        count={count}
        picks={picks.map(name => ({ key: name.toLowerCase(), label: name }))}
        chips={chips}
        disabled={disabled}
        noun="languages"
        onChange={next => save(next.map(pick => pick.label))}
      />
      <div className={styles.inlineGroup}>
        <label htmlFor={id} className={styles.subLabel}>Not listed</label>
        <input id={id} className={styles.text} placeholder="Type a language" value={text} disabled={disabled || (rules === "2024" && picks.length >= count)}
          onChange={event => setText(event.target.value)} onKeyDown={event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }} />
        <Button size="sm" variant="secondary" disabled={disabled || !text.trim() || (rules === "2024" && picks.length >= count)} onClick={add}>Add</Button>
      </div>
    </div>
  );
}
