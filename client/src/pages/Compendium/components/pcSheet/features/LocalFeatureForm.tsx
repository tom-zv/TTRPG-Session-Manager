import { useId, useState } from "react";
import type { PcFeatureGrant, PcGrantId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { CommandNote } from "../CommandNote.js";
import { GRANT_CATEGORY_LABELS } from "../play/GrantPreview.js";
import { addGrant, newLocalId, useBuildSave } from "./buildChanges.js";
import { ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeaturesTab.module.css";

const CATEGORIES = Object.keys(GRANT_CATEGORY_LABELS) as PcFeatureGrant["category"][];
const TIMINGS: { value: PcTiming | ""; label: string }[] = [
  { value: "", label: "None" },
  { value: "action", label: "Action" },
  { value: "bonus action", label: "Bonus Action" },
  { value: "reaction", label: "Reaction" },
  { value: "other", label: "Other" },
];

/** Paragraphs split on blank lines. */
export const textParagraphs = (text: string) => text.split(/\n\s*\n/).map(paragraph => paragraph.trim()).filter(Boolean);

/**
 * A character-local homebrew feature (surfaces U9 Add custom). It stays on this character only and
 * never touches the catalog; one build change.
 */
export function LocalFeatureForm({ onDone, onCancel }: { onDone: (grantId: PcGrantId) => void; onCancel?: () => void }) {
  const { command, localIssues, save } = useBuildSave();
  const ids = { name: useId(), category: useId(), text: useId(), source: useId(), timing: useId() };
  const [name, setName] = useState("");
  const [category, setCategory] = useState<PcFeatureGrant["category"]>("other");
  const [text, setText] = useState("");
  const [sourceLabel, setSourceLabel] = useState("");
  const [timing, setTiming] = useState<PcTiming | "">("");
  const [resource, setResource] = useState<ResourceDraft>(null);
  const [resourceError, setResourceError] = useState<string>();
  const [nameError, setNameError] = useState<string>();

  const submit = async () => {
    const uses = resourceFromDraft(resource);
    setResourceError(uses && "error" in uses ? uses.error : undefined);
    setNameError(name.trim() ? undefined : "Enter a name.");
    if (!name.trim() || (uses && "error" in uses)) return;
    const grant: PcFeatureGrant = {
      id: newLocalId("grant") as PcGrantId,
      name: name.trim(),
      source: { name: sourceLabel.trim() || "Custom" },
      category,
      choices: [],
      paragraphs: textParagraphs(text),
      ...(timing ? { timing } : {}),
    };
    const outcome = await save(build => addGrant(build, grant, uses), { describe: () => `${grant.name} added.` });
    if (outcome?.kind === "ok") onDone(grant.id);
  };

  return (
    <form
      noValidate
      className={styles.form}
      aria-label="Add custom feature"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className={styles.muted}>A custom feature stays on this character only.</p>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Name</label>
          <input id={ids.name} value={name} aria-invalid={nameError ? true : undefined} onChange={event => setName(event.target.value)} />
          {nameError && <span className={styles.error}>{nameError}</span>}
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.category}>Category</label>
          <select id={ids.category} value={category} onChange={event => setCategory(event.target.value as PcFeatureGrant["category"])}>
            {CATEGORIES.map(entry => <option key={entry} value={entry}>{GRANT_CATEGORY_LABELS[entry]}</option>)}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Source label</label>
          <input id={ids.source} value={sourceLabel} placeholder="Custom" onChange={event => setSourceLabel(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.timing}>Action timing</label>
          <select id={ids.timing} value={timing} onChange={event => setTiming(event.target.value as PcTiming | "")}>
            {TIMINGS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.text}>Rules text</label>
        <textarea id={ids.text} rows={5} value={text} onChange={event => setText(event.target.value)} />
      </div>
      <ResourceConfigFields value={resource} onChange={setResource} error={resourceError} />
      <CommandNote command={command} />
      {localIssues.length > 0 && (
        <ul className={styles.error} role="alert">{localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
      )}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={command.locked} loading={command.pending}>Add feature</Button>
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}
