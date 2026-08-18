import { useId, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcFeatureId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { CommandNote } from "../CommandNote.js";
import { recoveryLabel } from "../play/PlayTab.js";
import {
  addFeature, CATALOG_KIND_CATEGORY, catalogOrigin, catalogParagraphs, namesUnavailableLink, newLocalId,
  OPTIONAL_TIMING_OPTIONS, recoveryRules, useBuildSave,
} from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, type ChoiceDrafts } from "./ChoiceFields.js";
import { ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import { suggestTiming } from "./suggestTiming.js";
import styles from "./FeaturesTab.module.css";

type AcquireOptionFormProps = {
  detail: PcCatalogOptionDetail;
  /** After the save succeeded, with the new feature's ID. */
  onDone: (featureId: PcFeatureId) => void;
  onCancel: () => void;
};

/**
 * Adds a previewed catalog option to the character as one build change (surfaces U9): its
 * choices, optional limited uses and a summary. Prerequisites are guidance only.
 */
export function AcquireOptionForm({ detail, onDone, onCancel }: AcquireOptionFormProps) {
  const { command, localIssues, save } = useBuildSave();
  const timingId = useId();
  const [drafts, setDrafts] = useState<ChoiceDrafts>({});
  const [timing, setTiming] = useState<PcTiming | "">(() => suggestTiming(detail) ?? "");
  const [resource, setResource] = useState<ResourceDraft>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [resourceError, setResourceError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);

  const preview = choicesFromDrafts(detail.choices, drafts);
  const config = resourceFromDraft(resource);
  const summaryUses = config && !("error" in config) ? recoveryLabel(recoveryRules(config)) : undefined;
  const timingLabel = timing ? OPTIONAL_TIMING_OPTIONS.find(entry => entry.value === timing)?.label : undefined;

  const submit = async () => {
    const { choices, errors: choiceErrors } = choicesFromDrafts(detail.choices, drafts);
    const uses = resourceFromDraft(resource);
    setErrors(choiceErrors);
    setResourceError(uses && "error" in uses ? uses.error : undefined);
    if (Object.keys(choiceErrors).length > 0 || (uses && "error" in uses)) return;
    const feature: PcFeature = {
      id: newLocalId("feature") as PcFeatureId,
      name: detail.name,
      source: catalogOrigin(detail),
      category: CATALOG_KIND_CATEGORY[detail.kind],
      ...(detail.level !== undefined ? { level: detail.level } : {}),
      ...(timing ? { timing } : {}),
      choices,
      paragraphs: catalogParagraphs(detail),
    };
    setUnavailable(false);
    const outcome = await save(build => addFeature(build, feature, uses), { describe: () => `${detail.name} added.` });
    if (outcome?.kind === "ok") onDone(feature.id);
    else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) setUnavailable(true);
  };

  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Add ${detail.name}`}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <h4 className={styles.formHeading}>Add {detail.name}</h4>
      {detail.prerequisiteText && <p className={styles.muted}>Prerequisite (guidance): {detail.prerequisiteText}</p>}
      <ChoiceFields definitions={detail.choices} value={drafts} onChange={setDrafts} errors={errors} />
      <div className={styles.field}>
        <label htmlFor={timingId}>Action timing</label>
        <select id={timingId} value={timing} onChange={event => setTiming(event.target.value as PcTiming | "")}>
          {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
      </div>
      <ResourceConfigFields value={resource} onChange={setResource} error={resourceError} />
      <section className={styles.summary} aria-label="Summary">
        <h5 className={styles.subheading}>Summary</h5>
        <ul className={styles.plainList}>
          <li>{detail.name}</li>
          {preview.choices.map(choice => (
            <li key={choice.key}>
              {detail.choices.find(definition => definition.key === choice.key)?.label}: {choice.selections.map(pick => pick.label).join(", ")}
            </li>
          ))}
          {timingLabel && <li>Action timing: {timingLabel}</li>}
          {config && !("error" in config) && <li>{config.capacity} uses · {summaryUses}</li>}
        </ul>
      </section>
      {unavailable ? (
        <p className={styles.error} role="alert">No longer available. This option was hidden or removed after you opened it; nothing was added.</p>
      ) : (
        <CommandNote command={command} />
      )}
      {localIssues.length > 0 && (
        <ul className={styles.error} role="alert">
          {localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}
        </ul>
      )}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={command.locked} loading={command.pending}>Add to character</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
