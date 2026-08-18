import { useId, useState } from "react";
import type { PcFeature, PcFeatureId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { CommandNote } from "../CommandNote.js";
import { FEATURE_CATEGORY_LABELS } from "../play/FeaturePreview.js";
import { addFeature, newLocalId, OPTIONAL_TIMING_OPTIONS, useBuildSave } from "./buildChanges.js";
import { ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeaturesTab.module.css";

const CATEGORIES = Object.keys(FEATURE_CATEGORY_LABELS) as PcFeature["category"][];

/** Paragraphs split on blank lines. */
export const textParagraphs = (text: string) => text.split(/\n\s*\n/).map(paragraph => paragraph.trim()).filter(Boolean);

/**
 * A character-local homebrew feature (surfaces U9 Add custom). It stays on this character only and
 * never touches the catalog; one build change.
 */
export function LocalFeatureForm({ start, onDone, onCancel }: {
  /** What the form opens on, e.g. an action from Play's Actions. */
  start?: { timing?: PcTiming; trackUses?: boolean };
  onDone: (featureId: PcFeatureId) => void;
  onCancel?: () => void;
}) {
  const { command, localIssues, save } = useBuildSave();
  const ids = { name: useId(), category: useId(), text: useId(), source: useId(), timing: useId() };
  const [name, setName] = useState("");
  const [category, setCategory] = useState<PcFeature["category"]>("other");
  const [text, setText] = useState("");
  const [sourceLabel, setSourceLabel] = useState("");
  const [timing, setTiming] = useState<PcTiming | "">(start?.timing ?? "");
  const [combatManeuver, setCombatManeuver] = useState(false);
  const [resource, setResource] = useState<ResourceDraft>(start?.trackUses ? { capacity: "1", recovery: "long" } : null);
  const [resourceError, setResourceError] = useState<string>();
  const [nameError, setNameError] = useState<string>();

  const submit = async () => {
    const uses = resourceFromDraft(resource);
    setResourceError(uses && "error" in uses ? uses.error : undefined);
    setNameError(name.trim() ? undefined : "Enter a name.");
    if (!name.trim() || (uses && "error" in uses)) return;
    const feature: PcFeature = {
      id: newLocalId("feature") as PcFeatureId,
      name: name.trim(),
      source: { name: sourceLabel.trim() || "Custom" },
      category,
      choices: [],
      paragraphs: textParagraphs(text),
      ...(timing ? { timing } : {}),
      ...(combatManeuver ? { combatManeuver } : {}),
    };
    const outcome = await save(build => addFeature(build, feature, uses), { describe: () => `${feature.name} added.` });
    if (outcome?.kind === "ok") onDone(feature.id);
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
          <select id={ids.category} value={category} onChange={event => setCategory(event.target.value as PcFeature["category"])}>
            {CATEGORIES.map(entry => <option key={entry} value={entry}>{FEATURE_CATEGORY_LABELS[entry]}</option>)}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Source label</label>
          <input id={ids.source} value={sourceLabel} placeholder="Custom" onChange={event => setSourceLabel(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.timing}>Action timing</label>
          <select id={ids.timing} value={timing} onChange={event => setTiming(event.target.value as PcTiming | "")}>
            {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.text}>Rules text</label>
        <textarea id={ids.text} rows={5} value={text} onChange={event => setText(event.target.value)} />
      </div>
      <ResourceConfigFields value={resource} onChange={setResource} error={resourceError} />
      <label className={styles.checkRow}>
        <input type="checkbox" checked={combatManeuver} onChange={event => setCombatManeuver(event.target.checked)} />
        Combat maneuver
      </label>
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
