import { useId, useState } from "react";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { Button } from "src/components/Button/Button.js";
import { TABLE_LEVELS } from "./model/progressionTable.js";
import styles from "./ClassTable.module.css";

/** What the GM enters for a feature created from the Class table. */
export type NewFeature = { name: string; text: string; level: number };

/**
 * "New feature" in the Class table: a name, its text and the level it is gained at. The parent
 * writes it and links it; this form keeps what was typed until that has worked.
 */
export function InlineFeatureForm({ kindLabel, initialLevel, onSubmit, onCancel }: {
  kindLabel: string;
  initialLevel: number;
  /** Resolves with why the feature was not created, or undefined. */
  onSubmit: (feature: NewFeature) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [level, setLevel] = useState(String(initialLevel));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const ids = { name: useId(), text: useId(), level: useId() };
  const submit = async () => {
    const levelNumber = Number(level);
    const problem = !name.trim() ? "Enter the feature's name."
      : name.trim().length > PC_CATALOG_LIMITS.name ? `Use at most ${PC_CATALOG_LIMITS.name} characters for the name.`
      : !text.trim() ? "Enter what the feature does."
      : !Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > TABLE_LEVELS ? `Enter a level from 1 to ${TABLE_LEVELS}.`
      : undefined;
    setError(problem);
    if (problem) return;
    setPending(true);
    const refused = await onSubmit({ name: name.trim(), text: text.trim(), level: levelNumber });
    setPending(false);
    setError(refused);
  };
  return (
    <form
      className={styles.inlineForm}
      aria-label={`New ${kindLabel.toLowerCase()}`}
      onSubmit={event => {
        event.preventDefault();
        // The editor around it is not a form, but its keys must not see this Enter.
        event.stopPropagation();
        void submit();
      }}
    >
      <label htmlFor={ids.name}>Name</label>
      <input id={ids.name} value={name} disabled={pending} onChange={event => setName(event.target.value)} />
      <label htmlFor={ids.level}>Level</label>
      <input id={ids.level} className={styles.levelInput} inputMode="numeric" value={level} disabled={pending} onChange={event => setLevel(event.target.value)} />
      <label htmlFor={ids.text}>Text</label>
      <textarea id={ids.text} rows={3} value={text} disabled={pending} onChange={event => setText(event.target.value)} />
      {error && <p className={styles.error} role="alert">{error}</p>}
      <span className={styles.formActions}>
        <Button size="sm" type="submit" loading={pending}>Create {kindLabel.toLowerCase()}</Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button>
      </span>
    </form>
  );
}
