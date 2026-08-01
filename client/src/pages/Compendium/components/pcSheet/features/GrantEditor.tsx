import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PcFeatureGrant, PcManualPoolId, PcPoolDefinition, PcTiming } from "shared/DTO/pcSheets/types.js";
import { isPcManualPoolId } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { recoveryLabel } from "../play/PlayTab.js";
import {
  configFromPool, namesUnavailableLink, newLocalId, OPTIONAL_TIMING_OPTIONS, poolFromConfig, reconfigurePool,
  removeGrant, replaceGrant, useBuildSave, type BuildSave,
} from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { draftFromConfig, ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeaturesTab.module.css";

type Editing = "rename" | "timing" | "choices" | "uses" | "remove" | null;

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

function RenameForm({ grant, onClose }: { grant: PcFeatureGrant; onClose: () => void }) {
  const save = useBuildSave();
  const inputId = useId();
  const [name, setName] = useState(grant.name);
  return (
    <form
      noValidate
      className={styles.inlineForm}
      onSubmit={async event => {
        event.preventDefault();
        if (!name.trim()) return;
        const outcome = await save.save(build => replaceGrant(build, grant.id, current => ({ ...current, name: name.trim() })), {
          describe: () => `Renamed to ${name.trim()}.`,
          current: next => next.build.features.find(entry => entry.id === grant.id)?.name,
        });
        if (outcome?.kind === "ok") onClose();
      }}
    >
      <label htmlFor={inputId}>New name</label>
      <input id={inputId} value={name} onChange={event => setName(event.target.value)} />
      <Button size="sm" type="submit" variant="primary" disabled={!name.trim() || save.command.locked} loading={save.command.pending}>Save name</Button>
      <Button size="sm" onClick={onClose}>Cancel</Button>
      <SaveFeedback save={save} />
    </form>
  );
}

function TimingForm({ grant, onClose }: { grant: PcFeatureGrant; onClose: () => void }) {
  const save = useBuildSave();
  const selectId = useId();
  const [timing, setTiming] = useState<PcTiming | "">(grant.timing ?? "");
  return (
    <form
      noValidate
      className={styles.inlineForm}
      onSubmit={async event => {
        event.preventDefault();
        const label = OPTIONAL_TIMING_OPTIONS.find(entry => entry.value === timing)?.label ?? "None";
        const outcome = await save.save(
          build => replaceGrant(build, grant.id, current => {
            if (timing) return { ...current, timing };
            const next = { ...current };
            delete next.timing;
            return next;
          }),
          {
            describe: () => (timing ? `${grant.name} set to ${label}.` : `Action timing cleared for ${grant.name}.`),
            current: next => next.build.features.find(entry => entry.id === grant.id)?.timing ?? "None",
          },
        );
        if (outcome?.kind === "ok") onClose();
      }}
    >
      <label htmlFor={selectId}>Action timing</label>
      <select id={selectId} value={timing} onChange={event => setTiming(event.target.value as PcTiming | "")}>
        {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
      </select>
      <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save timing</Button>
      <Button size="sm" onClick={onClose}>Cancel</Button>
      <SaveFeedback save={save} />
    </form>
  );
}

function ChoicesForm({ grant, onClose }: { grant: PcFeatureGrant; onClose: () => void }) {
  const catalog = usePcCatalogAdapter();
  const load = catalog?.useDetail(grant.source.catalogId ?? null);
  const save = useBuildSave();
  const definitions = load?.data?.choices ?? [];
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
  if (definitions.length === 0) return note("This option has no choices.");
  const value = drafts ?? draftsFromChoices(definitions, grant.choices);
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Edit choices for ${grant.name}`}
      onSubmit={async event => {
        event.preventDefault();
        const result = choicesFromDrafts(definitions, value, grant.choices);
        setErrors(result.errors);
        if (Object.keys(result.errors).length > 0) return;
        setUnavailable(false);
        const outcome = await save.save(build => replaceGrant(build, grant.id, current => ({ ...current, choices: result.choices })), {
          describe: () => `Choices for ${grant.name} saved.`,
        });
        if (outcome?.kind === "ok") onClose();
        else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) setUnavailable(true);
      }}
    >
      <ChoiceFields definitions={definitions} value={value} onChange={setDrafts} errors={errors} />
      {unavailable && <p className={styles.error} role="alert">No longer available. A chosen option was hidden or removed; nothing was saved.</p>}
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save choices</Button>
        <Button size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

/** Which of a grant's tracked uses to configure, when it has more than one. */
function UsesForm({ grant, onClose }: { grant: PcFeatureGrant; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const manual = (grant.poolIds ?? []).flatMap(id => sheet.build.pools.filter(pool => pool.id === id));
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
      <PoolForm key={pool?.id ?? "new"} grant={grant} pool={pool} onClose={onClose} />
    </div>
  );
}

function PoolForm({ grant, pool, onClose }: { grant: PcFeatureGrant; pool: PcPoolDefinition | undefined; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  // The values the form opened with: a save applies only the fields changed from these to the latest pool.
  const [opening] = useState(() => (pool ? configFromPool(pool) : undefined));
  const [draft, setDraft] = useState<ResourceDraft>(() => draftFromConfig(opening));
  const [error, setError] = useState<string>();
  const sharedWith = pool ? [
    ...sheet.build.features.filter(entry => entry.id !== grant.id && entry.poolIds?.includes(pool.id)).map(entry => entry.name),
    ...sheet.build.spellSources.flatMap(source => source.spells.filter(spell => spell.freeUsePoolId === pool.id).map(spell => spell.name)),
  ] : [];
  const detailedRecovery = pool && (pool.recovery.length > 1 || pool.recovery.some(rule => rule.kind === "fixed" || rule.kind === "choice"));
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={`Configure uses for ${grant.name}`}
      onSubmit={async event => {
        event.preventDefault();
        const config = resourceFromDraft(draft);
        if (config && "error" in config) {
          setError(config.error);
          return;
        }
        setError(undefined);
        const outcome = await save.save(build => {
          if (pool && config) {
            return { ...build, pools: build.pools.map(entry => (entry.id === pool.id ? reconfigurePool(entry, config, opening) : entry)) };
          }
          if (pool && !config) {
            // Stop tracking: drop the link; the pool goes only if nothing else refers to it.
            const features = build.features.map(entry => (entry.id === grant.id ? { ...entry, poolIds: entry.poolIds?.filter(id => id !== pool.id) } : entry));
            const used = features.some(entry => entry.poolIds?.includes(pool.id))
              || build.spellSources.some(source => source.spells.some(spell => spell.freeUsePoolId === pool.id));
            return { ...build, features, pools: used ? build.pools : build.pools.filter(entry => entry.id !== pool.id) };
          }
          if (!config) return build;
          const poolId = newLocalId("pool") as PcManualPoolId;
          return {
            ...replaceGrant(build, grant.id, current => ({ ...current, poolIds: [...(current.poolIds ?? []), poolId] })),
            pools: [...build.pools, poolFromConfig(poolId, grant.name, grant.source, config)],
          };
        }, { describe: () => `Uses for ${grant.name} saved.` });
        if (outcome?.kind === "ok") onClose();
      }}
    >
      {detailedRecovery && (
        <p className={styles.muted}>Recovers: {recoveryLabel(pool.recovery)}. Kept unless you change when it recovers.</p>
      )}
      {sharedWith.length > 0 && (
        <p className={styles.muted}>Shared with {sharedWith.join(", ")}: changes apply to all of them, and it stays theirs if you stop tracking it here.</p>
      )}
      <ResourceConfigFields value={draft} onChange={setDraft} error={error} />
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save uses</Button>
        <Button size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

function RemoveConfirm({ grant, onClose, onRemoved }: { grant: PcFeatureGrant; onClose: () => void; onRemoved?: () => void }) {
  const save = useBuildSave();
  return (
    <div className={styles.confirm} role="group" aria-label={`Remove ${grant.name}`}>
      <p>Remove {grant.name} from this character? Its uses and any spells it grants go with it.</p>
      <SaveFeedback save={save} />
      <div className={styles.actions}>
        <Button
          size="sm"
          variant="danger"
          disabled={save.command.locked}
          loading={save.command.pending}
          onClick={async () => {
            const outcome = await save.save(build => removeGrant(build, grant.id), { describe: () => `${grant.name} removed.` });
            if (outcome?.kind === "ok") onRemoved?.();
          }}
        >
          Remove {grant.name}
        </Button>
        <Button size="sm" onClick={onClose}>Keep it</Button>
      </div>
    </div>
  );
}

type GrantEditing = {
  /** The `⋮` menu for the detail header, or null when this viewer cannot edit the grant. */
  menu: ReactNode;
  /** The open form or confirmation, shown under the detail. */
  panel: ReactNode;
};

/**
 * Editor actions for one structured grant (surfaces U9): Rename, Edit choices, Configure uses and
 * Remove, tucked into one `⋮` menu. Choosing one opens only that form under the detail. Each is
 * one build change carrying only that grant's edit.
 */
export function useGrantEditor(grant: PcFeatureGrant, onRemoved?: () => void): GrantEditing {
  const { sheet, context } = usePcSheetAdapter();
  const [editing, setEditing] = useState<Editing>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const isStructured = sheet.build.features.some(entry => entry.id === grant.id);
  const editable = context.capabilities.editBuild && isStructured;

  // The menu returns focus to its trigger; the form it opened takes it from there.
  useEffect(() => {
    if (!editing) return;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>("input, select, textarea") ?? panel)?.focus();
  }, [editing]);

  if (!editable) return { menu: null, panel: null };
  const close = () => {
    setEditing(null);
    triggerRef.current?.focus();
  };
  // Generated pools (slots, Hit Dice) are configured by the class, not here.
  const ownsManualPool = !grant.poolIds?.length || grant.poolIds.some(id => isPcManualPoolId(id as PcManualPoolId));
  const items: ActionMenuItem[] = [
    { label: "Rename", onSelect: () => setEditing("rename") },
    { label: "Action timing", onSelect: () => setEditing("timing") },
    ...(grant.source.catalogId !== undefined ? [{ label: "Edit choices", onSelect: () => setEditing("choices") }] : []),
    ...(ownsManualPool ? [{ label: "Configure uses", onSelect: () => setEditing("uses") }] : []),
    { label: "Remove", onSelect: () => setEditing("remove") },
  ];
  return {
    menu: <ActionMenu label={`Actions for ${grant.name}`} items={items} triggerRef={triggerRef} />,
    panel: editing && (
      <div ref={panelRef} tabIndex={-1} className={styles.editor}>
        {editing === "rename" && <RenameForm grant={grant} onClose={close} />}
        {editing === "timing" && <TimingForm grant={grant} onClose={close} />}
        {editing === "choices" && <ChoicesForm grant={grant} onClose={close} />}
        {editing === "uses" && <UsesForm grant={grant} onClose={close} />}
        {editing === "remove" && <RemoveConfirm grant={grant} onClose={close} onRemoved={onRemoved} />}
      </div>
    ),
  };
}
