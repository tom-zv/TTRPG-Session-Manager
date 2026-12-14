import { useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { pcAbilityAward, pcExpertiseOffers, pcExpertiseSkills, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { isPcManualPoolId } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { recoveryLabel } from "../play/PlayTab.js";
import { configFromPool, namesUnavailableLink, removeFeature, replaceFeature, useBuildSave, type BuildSave } from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { PcFeatureEditor } from "./PcFeatureEditor.js";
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

const TRAINING_CHOICES: ReadonlySet<PcCatalogChoice["kind"]> = new Set(["skill", "expertise", "proficiency"]);

/**
 * The acquire request for a feature's changed ability and training answers (02-R5, R6): the changed answers with the plan lines of
 * their new picks, so the save applies and judges them on the server, which releases what a replaced pick gave.
 */
export function trainingAcquire(feature: PcFeature, option: PcCatalogOptionDetail, build: PcBuild, answers: readonly PcFeatureChoice[]): PcAcquireRequest | undefined {
  const optionId = feature.source.catalogId;
  if (optionId === undefined) return undefined;
  const before = (key: string) => feature.choices.find(choice => choice.key === key);
  const changed = answers.filter(answer => (pcAbilityAward(option, answer.key) || option.choices.some(definition => definition.key === answer.key && TRAINING_CHOICES.has(definition.kind)))
    && JSON.stringify(answer) !== JSON.stringify(before(answer.key)));
  if (changed.length === 0) return undefined;
  const lines = resolveAcquirePlan(option, {
    build, characterLevel: pcTotalLevel(build), classId: feature.classId, featureId: feature.id, selections: [...answers],
  }).lines;
  const keys = changed.flatMap(answer => {
    const prefix = `choice.${answer.key}.`;
    // A replacement can move a different weight to the same ability. Confirm the whole new award.
    const award = pcAbilityAward(option, answer.key);
    if (award) return answer.selections.flatMap(({ key }) => [
      `${optionId}:abilityIncrease:${prefix}${key}`,
      ...(award.kind === "ability" && award.linkedSave ? [`${optionId}:save:${prefix}${key}`] : []),
    ]);
    const kept = new Set(before(answer.key)?.selections.map(selection => selection.key));
    return lines.filter(line => line.apply && !line.alreadyPresent).flatMap(line => {
      const detail = line.key.slice(line.key.indexOf(":", String(optionId).length + 1) + 1);
      // A pick at Expertise has a second line, `<pick>.expertise`, which belongs to the same pick.
      return detail.startsWith(prefix) && !kept.has(detail.slice(prefix.length).replace(/\.expertise$/, "")) ? [line.key] : [];
    });
  });
  return { optionId, featureId: feature.id, selections: changed, keys };
}

/** A feature's choices as Features offers them: an Expertise choice lists the skills the character is proficient in, as at a stop (N2), and what it holds already (F3-R2). */
function eligibleChoices(definitions: readonly PcCatalogChoice[], build: PcBuild, feature: PcFeature): PcCatalogChoice[] {
  const eligible = pcExpertiseSkills(build, `feature:${feature.id}`);
  return definitions.map(definition => definition.kind !== "expertise" ? definition : {
    ...definition,
    values: definition.values.filter(value => pcExpertiseOffers(value, eligible, build)
      || feature.choices.some(choice => choice.key === definition.key && choice.selections.some(selection => selection.key === value.value))),
  });
}

function ChoicesForm({ feature, onClose }: { feature: PcFeature; onClose: () => void }) {
  const catalog = usePcCatalogAdapter();
  const load = catalog?.useDetail(feature.source.catalogId ?? null);
  const save = useBuildSave();
  const { sheet } = usePcSheetAdapter();
  const definitions = eligibleChoices(load?.data?.choices ?? [], sheet.build, feature);
  const [drafts, setDrafts] = useState<ChoiceDrafts | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [unavailable, setUnavailable] = useState(false);
  const note = (message: string, status?: "status") => (
    <div className={styles.form}>
      <p className={styles.muted} role={status}>{message}</p>
      <div className={styles.actions}><Button size="sm" onClick={onClose}>Close</Button></div>
    </div>
  );
  if (!load || load.status === "error") return note("The catalog entry is not available, so its choices cannot be changed here.");
  if (load.status === "loading" || !load.data) return note("Loading choices…", "status");
  const option = load.data;
  if (definitions.length === 0) return note("This option has no choices.");
  const value = drafts ?? draftsFromChoices(definitions, feature.choices);
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Edit choices for ${feature.name}`}
      onSubmit={async event => {
        event.preventDefault();
        const result = choicesFromDrafts(definitions, value, feature.choices, catalog?.canAuthor);
        setErrors(result.errors);
        if (Object.keys(result.errors).length > 0) return;
        setUnavailable(false);
        const raised = trainingAcquire(feature, option, sheet.build, result.choices);
        const outcome = await save.save(build => replaceFeature(build, feature.id, current => ({ ...current, choices: result.choices })), {
          describe: () => `Choices for ${feature.name} saved.`,
        }, raised ? [raised] : undefined);
        if (outcome?.kind === "ok") onClose();
        else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) setUnavailable(true);
      }}
    >
      <ChoiceFields definitions={definitions} value={value} onChange={setDrafts} errors={errors} owner={load.data} />
      {unavailable && <p className={styles.error} role="alert">No longer available. A chosen option was hidden or removed; nothing was saved.</p>}
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save choices</Button>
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
  const detailedRecovery = pool && (pool.recovery.length > 1 || pool.recovery.some(rule => rule.kind === "fixed" || rule.kind === "choice"));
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
        <p className={styles.muted}>Recovers: {recoveryLabel(pool.recovery)}. Kept unless you change when it recovers.</p>
      )}
      {sharedWith.length > 0 && (
        <p className={styles.muted}>Shared with {sharedWith.join(", ")}: changes apply to all of them, and it stays theirs if you stop tracking it here.</p>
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

export function RemoveConfirm({ feature, onClose, onRemoved }: { feature: PcFeature; onClose: () => void; onRemoved?: () => void }) {
  const save = useBuildSave();
  return (
    <div className={styles.confirm} role="group" aria-label={`Remove ${feature.name}`}>
      <p>Remove {feature.name} from this character? Its uses and any spells it grants go with it.</p>
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button
          size="sm"
          variant="danger"
          disabled={save.command.locked}
          loading={save.command.pending}
          onClick={async () => {
            const outcome = await save.save(build => removeFeature(build, feature.id), { describe: () => `${feature.name} removed.` });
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
  const definitions = option?.status === "ready" ? eligibleChoices(option.data?.choices ?? [], sheet.build, feature) : [];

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
      <PcFeatureEditor feature={feature} definitions={definitions} owner={option?.status === "ready" ? option.data : undefined} onClose={close} returnFocusRef={triggerRef}
        renderFeedback={save => <SaveFeedback save={save} />}
        removal={<RemoveSection feature={feature} onRemoved={onRemoved} />} />
    ) : editing && (
      <Dialog isOpen onClose={close} title={`${EDIT_LABELS[editing]} · ${feature.name}`} className={styles.formDialog} returnFocusRef={triggerRef}>
        {editing === "choices" ? <ChoicesForm feature={feature} onClose={close} /> : <UsesForm feature={feature} onClose={close} />}
      </Dialog>
    ),
  };
}
