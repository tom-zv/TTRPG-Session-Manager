import { useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { isPcOriginText, pcTrainingOwnerIds, pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { withoutRetiredPools } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { pcCopyOwner, pcHeirOptionIds } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import { pcLostTrainingAndTraits } from "shared/domain/encounters/dnd5e/pcAcquire/lineageLosses.js";
import { pcReconcileTraits, titleCase } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import { pcReleasePickedSpeeds } from "shared/domain/encounters/dnd5e/pcAcquire/replacements.js";
import { pcRemovedEntries } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { isPcManualPoolId, pcGrantedEffects } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { removalNotes } from "../build/useChangePlan.js";
import { useReleasedIncreases, useSavedVitals } from "../build/useConstitutionVitals.js";
import { VitalsPreview } from "../build/VitalsPreview.js";
import { RemovesNote, SlotTablesNote } from "../build/choiceDecisions.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { recoveryLabel } from "../play/PlayTab.js";
import { NO_ANSWERS, releaseFeatureTraining } from "./acquireDraft.js";
import { configFromPool, namesUnavailableLink, removeFeature, replaceFeature, useBuildSave, type BuildSave } from "./buildChanges.js";
import { usePickRefusal } from "./useAcquirePreview.js";
import { useHeldVitals } from "./useHeldVitals.js";
import { ChoiceFields } from "./ChoiceFields.js";
import { FollowerChoices } from "./FollowerChoices.js";
import { PcFeatureEditor } from "./PcFeatureEditor.js";
import { eligibleChoices, useHeldChoices } from "./useHeldChoices.js";
import { applyUses, featureManualPools, poolScaling, poolSharers } from "./featureUses.js";
import { draftFromConfig, ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeaturesTab.module.css";

const EDIT_LABELS = { choices: "Edit choices", uses: "Limited uses" } as const;
type Editing = "details" | keyof typeof EDIT_LABELS | null;

function SaveFeedback({ save }: { save: BuildSave }) {
  return (
    <>
      <CommandNote command={save.command} />
      {save.localIssues.length > 0 && (
        <ul className={styles.error} role="alert">{save.localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
      )}
    </>
  );
}

function RemoveSection({ feature, onRemoved }: { feature: PcFeature; onRemoved: () => void }) {
  const removeRef = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className={styles.removeSection}>
      <Button ref={removeRef} size="sm" variant="danger-ghost" aria-expanded={confirming} onClick={() => setConfirming(!confirming)}>
        Remove feature
      </Button>
      {confirming && <RemoveConfirm feature={feature} onRemoved={onRemoved} onClose={() => {
        setConfirming(false);
        removeRef.current?.focus();
      }} />}
    </div>
  );
}

function ChoicesForm({ feature, onClose }: { feature: PcFeature; onClose: () => void }) {
  const catalog = usePcCatalogAdapter();
  const load = catalog?.useDetail(feature.source.catalogId ?? null);
  const note = (message: string, status?: "status") => (
    <div className={styles.form}>
      <p className={styles.muted} role={status}>{message}</p>
      <div className={styles.actions}><Button size="sm" onClick={onClose}>Close</Button></div>
    </div>
  );
  if (!load || load.status === "error") return note("The catalog entry is not available, so its choices cannot be changed here.");
  if (load.status === "loading" || !load.data) return note("Loading choices…", "status");
  return <ChoicesEditor feature={feature} option={load.data} onClose={onClose} emptyNote={note("This option has no choices.")} />;
}

/** The held feature's questions as the shared acquisition flow asks them: its package first, only the levels reached, and a changed answer acquired with the save. */
function ChoicesEditor({ feature, option, onClose, emptyNote }: { feature: PcFeature; option: PcCatalogOptionDetail; onClose: () => void; emptyNote: ReactNode }) {
  const catalog = usePcCatalogAdapter();
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  const held = useHeldChoices(feature, option);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const hitPoints = useHeldVitals(feature, option, held, catalog?.canAuthor);
  const refusal = usePickRefusal(held);
  const details = catalog?.useDetails(feature.source.catalogId ? [feature.source.catalogId] : []);
  const [unavailable, setUnavailable] = useState(false);
  if (held.definitions.length === 0 && !held.blocked) return emptyNote;
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Edit choices for ${feature.name}`}
      onSubmit={async event => {
        event.preventDefault();
        if (held.blocked || refusal.message) return;
        const result = held.commit(catalog?.canAuthor);
        setErrors(result.errors);
        if (Object.keys(result.errors).length > 0) return;
        setUnavailable(false);
        const outcome = await save.save(build => replaceFeature(build, feature.id, current => ({ ...current, choices: result.choices })), {
          describe: () => `Choices for ${feature.name} saved.`,
        }, result.requests.length > 0 ? result.requests : undefined, hitPoints?.confirm);
        if (outcome?.kind === "ok") onClose();
        else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) {
          if (!refusal.record(outcome.issues, result.requests, result.choices)) setUnavailable(true);
          details?.refresh();
        } else if (outcome?.kind === "conflict") details?.refresh();
      }}
    >
      <ChoiceFields definitions={held.definitions} value={held.drafts} onChange={held.setDrafts} errors={errors} owner={option} feature={feature} node={held.node} review={held.node?.review} />
      <FollowerChoices held={held} errors={errors} />
      <RemovesNote names={held.node?.removes} checks={held.node?.checks} />
      {held.dirty && <SlotTablesNote tables={held.tables} />}
      {hitPoints && <VitalsPreview sheet={sheet} vitals={hitPoints.vitals} answers={NO_ANSWERS} onAnswers={() => {}} disabled={save.command.locked} />}
      {refusal.message && <p role="alert">{refusal.message}</p>}
      {unavailable && <p className={styles.error} role="alert">No longer available. A chosen option was hidden or removed; nothing was saved.</p>}
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked || held.blocked || !!refusal.message} loading={save.command.pending}>Save choices</Button>
        <Button size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

/** Which of a feature's tracked uses to configure, when it has more than one. */
function UsesForm({ feature, onClose }: { feature: PcFeature; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const manual = featureManualPools(sheet.build, feature);
  const [poolId, setPoolId] = useState(manual[0]?.id);
  const selectId = useId();
  const pool = manual.find(entry => entry.id === poolId);
  return (
    <div className={styles.form}>
      {manual.length > 1 && (
        <div className={styles.field}>
          <label htmlFor={selectId}>Which uses</label>
          <select id={selectId} value={poolId} onChange={event => setPoolId(event.target.value as PcManualPoolId)}>
            {manual.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
        </div>
      )}
      <PoolForm key={pool?.id ?? "new"} feature={feature} pool={pool} onClose={onClose} />
    </div>
  );
}

function PoolForm({ feature, pool, onClose }: { feature: PcFeature; pool: PcPoolDefinition | undefined; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  // The values the form opened with: a save applies only the fields changed from these to the latest pool.
  const [opening] = useState(() => (pool ? configFromPool(pool) : undefined));
  const [draft, setDraft] = useState<ResourceDraft>(() => draftFromConfig(opening));
  const [error, setError] = useState<string>();
  const sharedWith = pool ? poolSharers(sheet.build, pool.id, feature.id) : [];
  // The submitted build keeps shared pools until the server checks for a remaining provider.
  const losesPool = pool && sharedWith.length > 0
    && !withoutRetiredPools(sheet.build, applyUses(sheet.build, feature.id, pool.id)).pools.some(entry => entry.id === pool.id);
  // What a later option adds to the recovery counts while the uses follow their rule: a counter made manual keeps its own.
  const recovery = (draft?.scaled && sheet.calculated.pools.find(entry => entry.id === pool?.id)?.recovery) || pool?.recovery;
  const detailedRecovery = recovery && (recovery.length > 1 || recovery.some(rule => "amount" in rule || rule.fromLevel !== undefined));
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Configure uses for ${feature.name}`}
      onSubmit={async event => {
        event.preventDefault();
        const config = resourceFromDraft(draft);
        if (config && "error" in config) {
          setError(config.error);
          return;
        }
        setError(undefined);
        const outcome = await save.save(build => applyUses(build, feature.id, pool?.id, config, opening), { describe: () => `Uses for ${feature.name} saved.` });
        if (outcome?.kind === "ok") onClose();
      }}
    >
      {detailedRecovery && (
        <p className={styles.muted}>Recovers: {recoveryLabel(recovery)}. Kept unless you change when it recovers.</p>
      )}
      {sharedWith.length > 0 && (
        <p className={styles.muted}>
          {losesPool
            ? `Changes affect everyone sharing this counter. If you stop tracking here, ${new Intl.ListFormat("en").format(sharedWith)} will also lose access to ${pool.label}.`
            : `Shared with ${sharedWith.join(", ")}: changes apply to all of them, and it stays theirs if you stop tracking it here.`}
        </p>
      )}
      <ResourceConfigFields value={draft} onChange={setDraft} error={error} scaling={poolScaling(sheet, pool?.id)} />
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save uses</Button>
        <Button size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

export function RemoveConfirm({ feature, onClose, onRemoved }: { feature: PcFeature; onClose: () => void; onRemoved?: () => void }) {
  const save = useBuildSave();
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  // A feat held for one of its picks stays when another owner gives it too.
  const { options, loading: reading } = (catalog?.useDetails ?? noDetails)(pcHeirOptionIds(sheet.build, [feature]));
  const without = removeFeature(sheet.build, feature.id, options, sheet.catalogStates);
  const details = (catalog?.useDetails ?? noDetails)(pcTrainingOwnerIds(sheet.build));
  const training = releaseFeatureTraining(sheet.build, without, details.options);
  const released = useReleasedIncreases(sheet, { build: training.build });
  const traits = pcReconcileTraits(sheet.build, { build: released.build, entity: { ...sheet.entity, abilityScores: released.scores } });
  const after = { build: traits.build, entity: pcReleasePickedSpeeds(sheet.build, traits, details.options) };
  const { rows } = pcRemovedEntries(sheet.build, after.build, details.options);
  const notes = removalNotes(rows, sheet.build);
  const names = pcLostTrainingAndTraits(sheet, after);
  for (const tool of sheet.build.toolExpertise ?? []) {
    if (!after.build.toolExpertise?.includes(tool)) names.push(`${tool} Expertise`);
  }
  for (const sense of sheet.entity.senses ?? []) {
    if (!after.entity.senses?.includes(sense)) names.push(titleCase(sense));
  }
  for (const [mode, distance] of Object.entries(sheet.entity.speeds)) {
    if (after.entity.speeds[mode] !== distance) names.push(`${titleCase(mode)} speed ${distance} ft.`);
  }
  const walking = new Set(pcGrantedEffects(after.build).walking.map(entry => entry.mode));
  for (const { mode } of pcGrantedEffects(sheet.build).walking) {
    if (!walking.has(mode) && sheet.entity.speeds[mode] === undefined) names.push(`${titleCase(mode)} speed equal to walking speed`);
  }
  const checks = without.features.filter(kept => pcCopyOwner(kept) === undefined && sheet.build.features.some(held => held.id === kept.id && held.from?.ref === `feature:${feature.id}` && !held.sourceParagraphs)).map(entry => entry.name);
  // A redacted owner can still supply a benefit. Only the locked save can tell.
  const hidden = pcTrainingOwners(without).some(({ ref, origin }) => origin.catalogId === undefined && sheet.catalogStates?.[ref]);
  if (hidden) checks.push(...new Set(names.splice(0)));
  if (feature.source.catalogId === undefined && sheet.catalogStates?.[`feature:${feature.id}`]) checks.push(`Benefits of ${feature.name}`);
  if (training.unsure) checks.push("Proficiencies");
  if (released.unread) checks.push("Ability scores");
  // A feature that raised Constitution gives back the hit points its levels got from it.
  const { vitals, changed, loading } = useSavedVitals(sheet, released, after, NO_ANSWERS);
  return (
    <div className={styles.confirm} role="group" aria-label={`Remove ${feature.name}`}>
      <p>Remove {feature.name} from this character?</p>
      {loading || reading || details.loading ? <p role="status">Reading the Compendium…</p> : (
        <section aria-label="Removes">
          <h5>Removes</h5>
          <ul>
            {rows.map((row, index) => <li key={index}>{row.label}{notes[index] && ` (${notes[index]})`}</li>)}
            {[...new Set(names)].map(name => <li key={name}>{name}</li>)}
          </ul>
        </section>
      )}
      <RemovesNote checks={checks} />
      {changed && !loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={NO_ANSWERS} onAnswers={() => {}} disabled={save.command.locked} />}
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button
          size="sm"
          variant="danger"
          disabled={save.command.locked || loading || reading || details.loading}
          loading={save.command.pending}
          onClick={async () => {
            const outcome = await save.save(build => removeFeature(build, feature.id, options, sheet.catalogStates), { describe: () => `${feature.name} removed.` }, undefined,
              changed ? vitals.confirm : undefined);
            if (outcome?.kind === "ok") onRemoved?.();
          }}
        >
          Remove {feature.name}
        </Button>
        <Button size="sm" onClick={onClose}>Keep it</Button>
      </div>
    </div>
  );
}

type FeatureEditing = {
  edit?: ReactNode;
  choices?: ReactNode;
  uses?: ReactNode;
  panel?: ReactNode;
};

/** Full-feature controls share one dialog and restore focus to the control that opened it. */
export function useFeatureEditing(feature: PcFeature, onRemoved: () => void): FeatureEditing {
  const { sheet, context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [editing, setEditing] = useState<Editing>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const editable = context.capabilities.editBuild && sheet.build.features.some(entry => entry.id === feature.id);
  const option = catalog?.useDetail(editable ? feature.source.catalogId ?? null : null);
  if (!editable) return {};
  // The text of the species or background asks nothing: those choices are the origin's own, answered in Build.
  const originText = isPcOriginText(sheet.build, feature);
  const definitions = option?.status === "ready" && !originText ? eligibleChoices(option.data?.choices ?? [], sheet.build, feature) : [];

  const close = () => setEditing(null);
  const openSection = (section: NonNullable<Editing>, event: MouseEvent<HTMLButtonElement>) => {
    triggerRef.current = event.currentTarget;
    setEditing(section);
  };
  // Generated pools (slots, Hit Dice) are configured by the class.
  return {
    edit: <Button size="sm" className={styles.featureControl} onClick={event => openSection("details", event)}>Edit feature</Button>,
    choices: definitions.length > 0 && (
      <Button size="sm" variant="ghost" className={styles.featureControl} onClick={event => openSection("choices", event)}>Edit choices</Button>
    ),
    uses: feature.poolIds?.some(isPcManualPoolId) && (
      <Button size="sm" variant="ghost" className={styles.featureControl} onClick={event => openSection("uses", event)}>
        Configure uses
      </Button>
    ),
    panel: editing === "details" ? (
      <PcFeatureEditor feature={feature} definitions={definitions} owner={option?.status === "ready" && !originText ? option.data : undefined} onClose={close} returnFocusRef={triggerRef}
        renderFeedback={save => <SaveFeedback save={save} />}
        removal={<RemoveSection feature={feature} onRemoved={onRemoved} />} />
    ) : editing && (
      <Dialog isOpen onClose={close} title={`${EDIT_LABELS[editing]} · ${feature.name}`} className={styles.formDialog} returnFocusRef={triggerRef}>
        {editing === "choices" ? <ChoicesForm feature={feature} onClose={close} /> : <UsesForm feature={feature} onClose={close} />}
      </Dialog>
    ),
  };
}
