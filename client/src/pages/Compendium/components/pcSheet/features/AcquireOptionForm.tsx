import { useReleasedIncreases, useSavedVitals } from "../build/useConstitutionVitals.js";
import { VitalsPreview } from "../build/VitalsPreview.js";
import { useId, useMemo, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcFeature, PcFeatureId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { needsClassLevel } from "shared/domain/dnd5e/featureUse.js";
import { isPcOriginKind, PC_KIND_CATEGORY } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { choiceEligibility } from "../build/choiceDecisions.js";
import { PendingOptionTag } from "./choosers/OptionChooser.js";
import { eligibilityDraft, usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { recoveryLabel } from "../play/PlayTab.js";
import {
  addFeature, catalogOrigin, catalogParagraphs, CATALOG_KIND_LABELS, namesUnavailableLink, newLocalId, OPTIONAL_TIMING_OPTIONS, recoveryRules, useBuildSave,
} from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, type ChoiceDrafts } from "./ChoiceFields.js";
import { acquireItemId, NO_ANSWERS, refusedLines, type AcquireAnswers, type AcquireItem } from "./acquireDraft.js";
import { AcquirePlanList } from "./AcquirePlanList.js";
import { ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import { suggestTiming } from "./suggestTiming.js";
import { useAcquirePreview, usePickRefusal } from "./useAcquirePreview.js";
import styles from "./FeaturesTab.module.css";

type AcquireOptionFormProps = {
  detail: PcCatalogOptionDetail;
  /** After the save succeeded, with the new feature's ID. */
  onDone: (featureId: PcFeatureId) => void;
  onCancel: () => void;
};

const CLASS_FEATURE_KINDS: readonly PcCatalogOptionDetail["kind"][] = ["classFeature", "subclassFeature", "optionalFeature"];

/**
 * Adds a catalog option to the character as one build save (surfaces U9, design §6): the feature
 * itself, and the acquire plan's ticked lines (uses, spells, proficiencies, features it grants) with
 * their choices. Prerequisites are guidance only. A class, subclass, species or background is added
 * as text only: what it grants comes with it in Build.
 */
export function AcquireOptionForm(props: AcquireOptionFormProps) {
  const catalog = usePcCatalogAdapter();
  return catalog && !isPcOriginKind(props.detail.kind)
    ? <PlannedAcquireForm {...props} catalog={catalog} />
    : <TextOnlyAcquireForm {...props} />;
}

function PlannedAcquireForm({ detail, onDone, onCancel, catalog }: AcquireOptionFormProps & { catalog: PcCatalogAdapter }) {
  const { sheet } = usePcSheetAdapter();
  const { command, localIssues, save } = useBuildSave();
  const timingId = useId();
  const classFieldId = useId();
  const [featureId] = useState(() => newLocalId("feature") as PcFeatureId);
  const [answers, setAnswers] = useState<AcquireAnswers>(NO_ANSWERS);
  const [timing, setTiming] = useState<PcTiming | "">(() => suggestTiming(detail) ?? "");
  const [resource, setResource] = useState<ResourceDraft>(null);
  const [classId, setClassId] = useState<PcClassId | "">("");
  const [resourceError, setResourceError] = useState<string>();
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [unavailable, setUnavailable] = useState(false);

  const item: AcquireItem = useMemo(() => ({ optionId: detail.id, featureId, answered: true, ...(classId ? { classId } : {}) }), [detail.id, featureId, classId]);
  const items = useMemo(() => [item], [item]);
  // The feature starts without answers: the preview reads the typed drafts against the questions reached now, a package's
  // question included, so the save below carries only the active package's full answer, never a left-behind one (12-R1).
  const feature: PcFeature = {
    id: featureId, name: detail.name, source: catalogOrigin(detail), category: PC_KIND_CATEGORY[detail.kind],
    ...(detail.level !== undefined ? { level: detail.level } : {}), ...(timing ? { timing } : {}), ...(classId ? { classId } : {}),
    choices: [], paragraphs: catalogParagraphs(detail),
  };
  const uses = resourceFromDraft(resource);
  const featureKey = JSON.stringify(feature);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- `featureKey` stands for `feature`
  const base = useMemo(() => ({ build: addFeature(sheet.build, feature), entity: sheet.entity, stored: sheet.build }), [sheet.build, sheet.entity, featureKey]);
  const { preview, refresh } = useAcquirePreview(catalog, base, items, answers);
  const { vitals, loading: vitalsLoading } = useSavedVitals(sheet, useReleasedIncreases(sheet, { build: base.build }), preview, answers);
  const refusal = usePickRefusal(preview);
  const root = preview.nodes.find(node => node.id === acquireItemId(item));
  const choices = root?.given ?? [];
  const reachedChoices = [...(root?.choices ?? []), ...(root?.earlierChoices ?? [])];

  const lines = preview.nodes.flatMap(node => node.lines);
  const planHasPool = lines.some(line => line.line.kind === "pool");
  const ticked = lines.filter(line => line.state === "add" && line.ticked).length;
  const timingLabel = timing ? OPTIONAL_TIMING_OPTIONS.find(entry => entry.value === timing)?.label : undefined;
  const asksClass = sheet.build.classes.length > 0
    && (CLASS_FEATURE_KINDS.includes(detail.kind) || lines.some(line => line.line.unticked === "class") || !!detail.metadata.uses?.some(needsClassLevel));

  const blocked = !!refusal.message || unavailable || preview.unavailable.includes(detail.id) || preview.invalid || preview.loading || vitalsLoading;
  const submit = async () => {
    const trackedUses = planHasPool ? undefined : uses;
    setResourceError(trackedUses && "error" in trackedUses ? trackedUses.error : undefined);
    if (blocked || (trackedUses && "error" in trackedUses)) return;
    setRefused({ lines: {}, other: [] });
    const outcome = await save(
      build => addFeature(build, { ...feature, choices }, trackedUses), { describe: () => `${detail.name} added.` }, preview.requests, vitals.confirm,
    );
    if (outcome?.kind === "ok") onDone(featureId);
    else if (outcome?.kind === "invalid") {
      if (refusal.record(outcome.issues, preview.requests, choices)) {
        // The named warning follows the draft. A duplicate command note would outlive the pick.
        if (outcome.issues.length === 1) command.dismiss();
        refresh();
      } else if (outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
        // The Compendium changed since the preview was read: read it again and name what was refused.
        setRefused(refusedLines(preview, outcome.issues));
        refresh();
      } else if (namesUnavailableLink(outcome.issues)) {
        setUnavailable(true);
        refresh();
      }
    } else if (outcome?.kind === "conflict") refresh();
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
      <h4 className={styles.formHeading}>Add {detail.name}
        <PendingOptionTag eligibility={eligibilityDraft(preview.build)} picks={[{ key: featureId, label: detail.name, catalogId: detail.id }]} />
      </h4>
      {detail.prerequisiteText && <p className={styles.muted}>Prerequisite (guidance): {detail.prerequisiteText}</p>}
      {asksClass && (
        <div className={styles.field}>
          <label htmlFor={classFieldId}>Follows class</label>
          <select id={classFieldId} value={classId} onChange={event => setClassId(event.target.value as PcClassId | "")}>
            <option value="">{detail.parent ? "Its own class" : "None"}</option>
            {sheet.build.classes.map(entry => <option key={entry.id} value={entry.id}>{entry.origin.name} {entry.level}</option>)}
          </select>
        </div>
      )}
      <section aria-label="This adds">
        <h5 className={styles.subheading}>This adds</h5>
        {!preview.loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />}
        <AcquirePlanList preview={preview} answers={answers} onAnswers={setAnswers} refused={refused.lines} disabled={command.locked} showUnavailable={false} />
      </section>
      <div className={styles.field}>
        <label htmlFor={timingId}>Action timing</label>
        <select id={timingId} value={timing} onChange={event => setTiming(event.target.value as PcTiming | "")}>
          {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
      </div>
      {!planHasPool && <ResourceConfigFields value={resource} onChange={setResource} error={resourceError} />}
      <section className={styles.summary} aria-label="Summary">
        <h5 className={styles.subheading}>Summary</h5>
        <ul className={styles.plainList}>
          <li>{detail.name}</li>
          {choices.map(choice => {
            const definition = reachedChoices.find(entry => entry.key === choice.key) ?? detail.choices.find(entry => entry.key === choice.key);
            const eligibility = root && definition && choiceEligibility(preview.build, root, definition);
            return (
              <li key={choice.key}>
                {definition?.label}: {choice.selections.map(pick => pick.label).join(", ")}
                {eligibility && <PendingOptionTag eligibility={eligibility} picks={choice.selections} />}
              </li>
            );
          })}
          {timingLabel && <li>Action timing: {timingLabel}</li>}
          {!planHasPool && uses && !("error" in uses) && <li>{uses.capacity} uses · {recoveryLabel(recoveryRules(uses))}</li>}
          {ticked > 0 && <li>{ticked} {ticked === 1 ? "line" : "lines"} ticked above</li>}
        </ul>
      </section>
      {refused.other.length > 0 && (
        <ul className={styles.error} role="alert">
          {refused.other.map((message, index) => <li key={index}>{message}</li>)}
        </ul>
      )}
      {Object.keys(refused.lines).length > 0 && (
        <p className={styles.error} role="alert">The Compendium changed since this opened. Check the marked lines and add again.</p>
      )}
      {refusal.message && <p role="alert">{refusal.message}</p>}
      {preview.unavailable.length > 0 || unavailable ? (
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
        <Button type="submit" variant="primary" disabled={command.locked || blocked} loading={command.pending}>
          Add to character
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** A class, subclass, species or background kept as a feature's text, or any option where the host has no catalog. */
function TextOnlyAcquireForm({ detail, onDone, onCancel }: AcquireOptionFormProps) {
  const catalog = usePcCatalogAdapter();
  const { command, localIssues, save } = useBuildSave();
  const [drafts, setDrafts] = useState<ChoiceDrafts>({});
  const refusal = usePickRefusal({ drafts });
  const details = catalog?.useDetails([detail.id]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [unavailable, setUnavailable] = useState(false);

  const submit = async () => {
    if (refusal.message || unavailable) return;
    const { choices, errors: choiceErrors } = choicesFromDrafts(detail.choices, drafts, [], catalog?.canAuthor);
    setErrors(choiceErrors);
    if (Object.keys(choiceErrors).length > 0) return;
    const feature: PcFeature = {
      id: newLocalId("feature") as PcFeatureId, name: detail.name, source: catalogOrigin(detail), category: PC_KIND_CATEGORY[detail.kind],
      ...(detail.level !== undefined ? { level: detail.level } : {}), choices, paragraphs: catalogParagraphs(detail),
    };
    const outcome = await save(build => addFeature(build, feature), { describe: () => `${detail.name} added.` });
    if (outcome?.kind === "ok") onDone(feature.id);
    else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) {
      if (!refusal.record(outcome.issues, [], choices)) setUnavailable(true);
      else if (outcome.issues.length === 1) command.dismiss();
      details?.refresh();
    } else if (outcome?.kind === "conflict") details?.refresh();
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
      {isPcOriginKind(detail.kind) && (
        <p className={styles.muted}>
          This adds the {CATALOG_KIND_LABELS[detail.kind].toLowerCase()}'s text only. To get what it grants, choose it in Build.
        </p>
      )}
      <ChoiceFields definitions={detail.choices} value={drafts} onChange={setDrafts} errors={errors} owner={detail} />
      {refusal.message && <p role="alert">{refusal.message}</p>}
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
        <Button type="submit" variant="primary" disabled={command.locked || !!refusal.message || unavailable} loading={command.pending}>Add to character</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
