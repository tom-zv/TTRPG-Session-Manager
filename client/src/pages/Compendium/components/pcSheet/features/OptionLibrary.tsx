import { RelatedEffects } from "../../effects/RelatedEffects.js";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  type PcCatalogChoice, type PcCatalogKind, type PcCatalogOptionDetail,
  type PcCatalogOptionSummary, type PcCatalogQuery, type PcCatalogWriteResult,
} from "shared/DTO/pcCatalog/types.js";
import { pcSectionText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcBranchChoices, pcUnavailableFeat } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import type { PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { useAsyncAction } from "../../provenance/useAsyncAction.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { BrowserActiveContext } from "../../browser/BrowserLayout.js";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import { MdGroups } from "react-icons/md";
import Dialog from "src/components/Dialog/Dialog.js";
import { ActionMenu } from "../../ActionMenu/ActionMenu.js";
import { useOptionEditUrl } from "../../../hooks/useCompendiumUrl.js";
import { BrowserListStatus } from "../../browser/BrowserListStatus.js";
import { BrowserToolbar } from "../../browser/BrowserToolbar.js";
import { OptionEditorPane, OptionUnsavedBar } from "../../options/editor/OptionEditing.js";
import { dropOptionSlot } from "../../options/editor/optionDraftStore.js";
import { OriginBadge } from "../../provenance/OriginBadge.js";
import { ProvenanceNote } from "../../provenance/ProvenanceNote.js";
import { RenameNotice, repairedBy, type Repaired } from "../../provenance/RenameNotice.js";
import { UsagePanel } from "../../provenance/UsagePanel.js";
import { ProvenanceDialogs, provenanceActions, type ProvenanceOverlay } from "../../provenance/provenanceActions.js";
import { LinkedText } from "../../RichText/LinkedText.js";
import { CampaignsDialog } from "../../sheetEditor/CampaignsDialog.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogAdapter, type PcCatalogLifecycle } from "../catalogAdapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquireOptionForm } from "./AcquireOptionForm.js";
import { EMPTY_OPTION_FILTERS, OptionFilters, activeOptionFilterCount, type OptionFilterState } from "./OptionFilters.js";
import { formatOptionMeta, sanitizeQueryForKind } from "./optionKindConfig.js";
import browserStyles from "../../browser/Browser.module.css";
import { familyName } from "./familyNames.js";
import styles from "./FeaturesTab.module.css";
import previewStyles from "./OptionPreview.module.css";

const PAGE_SIZE = 25;
export { PARENT_FILTER_KINDS } from "./OptionFilters.js";

/** Filters a picker fixes, e.g. `{ kind: "subclass", parentId }` for step 10's build editor. */
export type PcOptionFilter = Partial<Pick<PcCatalogQuery, "kind" | "parentId" | "family" | "source" | "level" | "edition">>;

export type OptionLibraryProps = {
  /** `assign`: inside a sheet's Features → Browse. `library`: without a character (no sheet adapter needed). */
  mode: "assign" | "library";
  layout?: PcSheetLayout;
  /** Fixed filters; their controls are hidden. */
  filter?: PcOptionFilter;
  /**
   * Picker mode for a build editor: the preview's action selects the option once and saves nothing
   * to the sheet.
   */
  onPick?: (option: PcCatalogOptionDetail) => void;
  /** The pick action's label (default "Select"). */
  pickLabel?: string;
  /** After Add to character succeeded, with the new feature. */
  onAcquired?: (featureId: PcFeatureId) => void;
  /** The Compendium owns the URL selection and layout of its standalone library. */
  selectedId?: number | null;
  onSelect?: (id: number | null) => void;
  /** `toolbar` (search and filters) sits above `list`, which scrolls on its own. */
  renderLayout?: (parts: { toolbar: ReactNode; list: ReactNode; detail: ReactNode; showingDetail: boolean; close: () => void }) => ReactNode;
};

/** Catalog IDs the character already has as a feature, class, subclass, species or background. */
function acquiredCatalogIds(sheet: PcSheet): Set<number> {
  const { build } = sheet;
  const origins = [
    ...build.features.map(feature => feature.source),
    ...build.classes.flatMap(entry => [entry.origin, entry.subclass]),
    build.species,
    build.background,
  ];
  return new Set(origins.flatMap(origin => (origin?.catalogId !== undefined ? [origin.catalogId] : [])));
}

/** Arrow keys, Home and End move focus between the row buttons of the page; opening stays on Enter and click. */
function moveRowFocus(event: KeyboardEvent<HTMLUListElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 }[event.key];
  if (step === undefined) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-option-row]")];
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, at + step));
  rows[next]?.focus();
}

function choiceSummary(choice: PcCatalogChoice): string {
  switch (choice.kind) {
    case "ability":
    case "skill":
    case "proficiency":
      return `Choose ${choice.count} of ${choice.values.map(value => value.label).join(", ")}`;
    case "expertise":
      return `Expertise in ${choice.count} of ${choice.values.map(value => value.label).join(", ")} you are proficient in`;
    case "weightedAbility":
      return `Increase ${choice.values.map(value => value.label).join(", ")} by ${choice.distributions.map(entry => entry.map(weight => `+${weight}`).join("/")).join(" or ")}`;
    case "lineage":
    case "variant":
    case "catalog":
      return `Choose ${choice.count}: ${choice.options.map(option => option.name).join(", ") || "none visible"}`;
    case "feat":
    case "optionalFeature":
      return choice.kind === "feat" && !choice.filter.families.length ? `Choose ${choice.count} of any feat`
        : `Choose ${choice.count} from ${[...new Set(choice.filter.families.map(familyName))].join(", ")}`;
    case "spell":
      return `Choose ${choice.count} spell${choice.count === 1 ? "" : "s"}${choice.filter.levels ? ` of level ${choice.filter.levels.join(", ")}` : ""}${choice.filter.classes ? ` from the ${choice.filter.classes.join(", ")} list` : ""}`;
    case "manual":
      return choice.text;
  }
}

/** A class's multiclass training is asked for separately from its starting training, under the same words. */
const choiceLabel = (choice: PcCatalogChoice) => "context" in choice && choice.context === "multiclass" ? `${choice.label} (multiclassing)` : choice.label;

const ABILITY_WORDS: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

/** The facts a player compares options by, read from the option's rules: a class's Hit Die, saves and so on. */
function keyFacts({ metadata }: PcCatalogOptionDetail): { label: string; value: string }[] {
  const upper = (values: readonly string[]) => values.map(value => value.toUpperCase()).join(", ");
  const facts: { label: string; value: string }[] = [];
  if (metadata.hitDie) facts.push({ label: "Hit Die", value: `${metadata.hitDie.count === 1 ? "" : metadata.hitDie.count}d${metadata.hitDie.faces}` });
  if (metadata.primaryAbilities?.length) facts.push({ label: "Primary ability", value: upper(metadata.primaryAbilities) });
  if (metadata.savingThrows?.length) facts.push({ label: "Saving throws", value: upper(metadata.savingThrows) });
  const casting = metadata.spellcasting?.progression === "none" ? undefined : metadata.spellcasting?.ability ?? metadata.spellcastingAbility;
  if (casting) facts.push({ label: "Spellcasting", value: casting.toUpperCase() });
  if (metadata.subclassEntryLevel !== undefined) facts.push({ label: "Subclass", value: `Level ${metadata.subclassEntryLevel}` });
  const increases = (metadata.abilityIncreases ?? []).flatMap(({ ability, amount }) => {
    const name = ABILITY_WORDS[ability.trim().toLowerCase().slice(0, 3)];
    return name && amount !== 0 ? [`${name} ${amount > 0 ? "+" : "−"}${Math.abs(amount)}`] : [];
  });
  if (increases.length > 0) facts.push({ label: "Ability increase", value: increases.join(", ") });
  if (metadata.sizes?.length) facts.push({ label: "Size", value: metadata.sizes.join(" or ") });
  const speeds = Object.entries(metadata.speeds ?? {}).filter(([mode]) => !Object.hasOwn(metadata.speedBranches ?? {}, mode));
  if (speeds.length > 0) facts.push({ label: "Speed", value: speeds.map(([mode, feet]) => `${mode === "walk" ? "" : `${mode} `}${feet} ft.`).join(", ") });
  return facts;
}

/**
 * An option's detail: its key facts first, then the text, prerequisites as guidance, choices and the
 * options it links to. Never changes anything. "See also" is one entry per linked option; with
 * `onOpenReference` each opens that option in the same place.
 */
export function OptionPreview({ detail, fixedKind, onOpenReference }: {
  detail: PcCatalogOptionDetail;
  fixedKind?: PcCatalogKind | "";
  onOpenReference?: (reference: PcCatalogOptionDetail["references"][number]["option"]) => void;
}) {
  const headingId = useId();
  const facts = keyFacts(detail);
  const groups = pcBranchChoices(detail);
  const choices = detail.choices.filter(choice => !choice.branch);
  const unavailableFeat = pcUnavailableFeat(detail);
  const references = [...detail.references].sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
  return (
    <article className={`${styles.detail} ${previewStyles.preview}`} aria-labelledby={headingId}>
      <header className={styles.detailHeader}>
        <h4 id={headingId} className={styles.detailName}>{detail.name}</h4>
        <span className={styles.muted}>{formatOptionMeta({ ...detail, metadata: undefined }, fixedKind)}{detail.page !== undefined ? `, page ${detail.page}` : ""}</span>
      </header>
      {facts.length > 0 && (
        <dl className={previewStyles.facts} aria-label="Key facts">
          {facts.map(fact => (
            <div key={fact.label} className={previewStyles.fact}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {detail.prerequisiteText && <p className={styles.guidance}>Prerequisite (guidance, not enforced): <LinkedText text={detail.prerequisiteText} /></p>}
      {detail.sections.length > 0 && (
        <div className={previewStyles.body}>
          {detail.sections.map((section, index) => (
            <LinkedText key={index} block text={pcSectionText(section, true)} />
          ))}
        </div>
      )}
      <ProvenanceNote origin={detail.origin} source={detail.source} />
      {(groups.length > 0 || choices.length > 0 || unavailableFeat) && (
        <section aria-label="Choices">
          <h5 className={styles.subheading}>Choices</h5>
          <ul className={styles.plainList}>
            {groups.map(group => (
              <li key={group.key}>
                <strong>{group.label}</strong>
                {group.kind === "proficiency" && group.values.length > 0 && `: ${group.values.map(value => value.label).join(" or ")}`}
              </li>
            ))}
            {unavailableFeat && <li><strong>{unavailableFeat}</strong></li>}
            {choices.map(choice => {
              if (detail.kind === "species" && choice.kind === "feat" && choice.key === "custom-lineage-feat"
                && choice.count === 1 && !choice.filter.families.length && !choice.filter.sources?.length) {
                return <li key={choice.key}><strong>{choice.label}</strong></li>;
              }
              return (
                <li key={choice.key}><strong>{choiceLabel(choice)}:</strong> {choice.kind === "manual" ? <LinkedText text={choice.text} /> : choiceSummary(choice)}</li>
              );
            })}
          </ul>
        </section>
      )}
      {references.length > 0 && (
        <section aria-label="References">
          <h5 className={styles.subheading}>See also</h5>
          <ul className={previewStyles.references}>
            {references.map(reference => (
              // A class lists one feature at several levels (the 2024 Bard's Ability Score Improvement at 4, 8, 12 and 16).
              <li key={`${reference.relation}-${reference.option.id}-${reference.level ?? ""}`} className={previewStyles.reference}>
                {onOpenReference ? (
                  <button type="button" className={previewStyles.referenceButton} onClick={() => onOpenReference(reference.option)}>
                    {reference.option.name}
                  </button>
                ) : <span className={previewStyles.referenceName}>{reference.option.name}</span>}
                {reference.level !== undefined && <span className={previewStyles.referenceLevel}>Level {reference.level}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

const FEATURE_KIND_OF: Partial<Record<PcCatalogKind, PcCatalogKind>> = { class: "classFeature", subclass: "subclassFeature" };

/** The most one page of the list returns, so a class's children are counted from one read. */
const CHILD_PAGE = 100;

function HideShowButton({ catalog, id, hidden, name, kind }: {
  catalog: PcCatalogAdapter; id: number; hidden: boolean; name: string; kind: PcCatalogKind;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  // Only a class or subclass being shown can have features to offer; the read is skipped otherwise.
  const featureKind = FEATURE_KIND_OF[kind];
  const children = catalog.useSearch(
    { parentId: id, kind: featureKind, limit: CHILD_PAGE },
    { enabled: hidden && featureKind !== undefined },
  );
  const readsFeatures = hidden && featureKind !== undefined;
  const hiddenFeatures = readsFeatures ? (children.data?.rows ?? []).filter(row => row.placement?.hidden) : [];
  // Until the read answers, Show cannot tell whether to ask; if it failed, Show works on the option alone and says so.
  const featuresLoading = readsFeatures && children.status === "loading";
  const featuresUnchecked = readsFeatures && children.status === "error";

  const run = async (alsoFeatures: boolean) => {
    setAsking(false);
    setPending(true);
    setError(undefined);
    const features = alsoFeatures ? hiddenFeatures : [];
    const outcome = await catalog.setVisibility(id, !hidden);
    if (outcome.kind === "invalid") setError(outcome.issues.map(issue => issue.message).join(" "));
    else if (outcome.kind === "unavailable") setError("This option is no longer available.");
    else if (outcome.kind === "failed") setError(outcome.message);
    else if (features.length > 0) {
      // One call per feature: the visibility route has no batch form.
      const notShown: string[] = [];
      for (const feature of features) {
        const result = await catalog.setVisibility(feature.id, false);
        if (result.kind !== "ok") notShown.push(feature.name);
      }
      if (notShown.length > 0) setError(`${name} is shown, but these features were not: ${notShown.join(", ")}.`);
    } else if (featuresUnchecked) setError(`${name} is shown, but its hidden features could not be checked.`);
    setPending(false);
  };

  return (
    <>
      <Button size="sm" loading={pending || featuresLoading} onClick={() => (hiddenFeatures.length > 0 ? setAsking(true) : void run(false))}>
        {hidden ? `Show ${name}` : `Hide ${name}`}
      </Button>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {asking && (
        <Dialog isOpen onClose={() => setAsking(false)} title={`Show ${name}`}>
          <p>{hiddenFeatures.length === 1 ? "Also show its 1 hidden feature?" : `Also show its ${hiddenFeatures.length} hidden features?`}</p>
          <div className={styles.actions}>
            <Button variant="primary" onClick={() => void run(true)}>{hiddenFeatures.length === 1 ? "Show with its feature" : "Show with its features"}</Button>
            <Button onClick={() => void run(false)}>Show only {name}</Button>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** The GM's reset, duplicate, delete and campaigns for one stored option, through the host's lifecycle. */
function OptionLifecycleMenu({ catalog, detail, onOpen, onGone, onReset, dirty = false }: {
  catalog: PcCatalogAdapter; detail: PcCatalogOptionDetail; onOpen: (id: number) => void; onGone: () => void;
  onReset: (saved: PcCatalogWriteResult) => void;
  /** In the editor: the draft has changes, so a reset (which ends the edit) and a move to the copy wait. */
  dirty?: boolean;
}) {
  const [overlay, setOverlay] = useState<ProvenanceOverlay | "campaigns" | null>(null);
  const lifecycle = catalog.lifecycle;
  // The options that name this one as their parent, so the delete says what goes with it before the first click.
  const children = catalog.useSearch({ parentId: detail.id, limit: CHILD_PAGE }, { enabled: !!lifecycle && overlay === "delete" });
  if (!lifecycle) return null;
  const childRows = children.data?.rows ?? [];
  // A subclass has features of its own, which this direct count leaves out.
  const deleteDependants = children.data
    ? { count: children.data.total, atLeast: childRows.some(row => FEATURE_KIND_OF[row.kind] !== undefined) || children.data.total > childRows.length }
    : undefined;
  const shared = provenanceActions({ origin: detail.origin, open: setOverlay });
  return (
    <>
      <ActionMenu
        label={`Actions for ${detail.name}`}
        items={[
          ...[...shared.reset, ...shared.duplicate].map(item => ({ ...item, disabled: dirty })),
          { label: "Available in…", icon: <MdGroups />, onSelect: () => setOverlay("campaigns") },
          ...shared.remove,
        ]}
      />
      {overlay === "campaigns" ? (
        <OptionCampaignsDialog name={detail.name} id={detail.id} lifecycle={lifecycle} onClose={() => setOverlay(null)} onGone={() => { setOverlay(null); onGone(); }} />
      ) : (
        <ProvenanceDialogs
          overlay={overlay}
          onClose={() => setOverlay(null)}
          onDuplicated={copy => onOpen((copy as PcCatalogOptionDetail).id)}
          onReset={answer => onReset(answer as PcCatalogWriteResult)}
          onDeleted={onGone}
          adapter={{
            noun: "option",
            name: detail.name,
            current: detail.authoring ?? detail,
            optionalKeys: ["edition", "level", "families", "prerequisiteText", "prerequisites", "parentId", "page"],
            officialKey: lifecycle.officialKey(detail.id),
            loadOfficial: () => lifecycle.official(detail.id),
            reset: () => lifecycle.reset(detail.id),
            duplicate: input => lifecycle.duplicate(detail.id, input),
            remove: ({ cascade, expected }) => lifecycle.remove(detail.id, cascade, expected),
            deleteWaiting: children.status === "loading" && overlay === "delete",
            deleteDependants,
          }}
        />
      )}
    </>
  );
}

/** "Available in…" for an option: reads its campaigns when opened, so the list is never stale. */
function OptionCampaignsDialog({ name, id, lifecycle, onClose, onGone }: {
  name: string; id: number; lifecycle: NonNullable<PcCatalogAdapter["lifecycle"]>; onClose: () => void; onGone: () => void;
}) {
  const [initial, setInitial] = useState<{ value: CompendiumCampaigns } | { error: string } | null>(null);
  const action = useAsyncAction();
  useEffect(() => {
    let current = true;
    lifecycle.campaigns(id).then(
      value => { if (current) setInitial({ value }); },
      (error: unknown) => { if (current) setInitial({ error: error instanceof Error ? error.message : "Could not read the campaigns." }); },
    );
    return () => { current = false; };
  }, [lifecycle, id]);
  if (initial === null || "error" in initial) {
    return (
      <Dialog isOpen onClose={onClose} title={`Campaigns for ${name}`}>
        <p role={initial ? "alert" : "status"}>{initial ? initial.error : "Reading the campaigns…"}</p>
      </Dialog>
    );
  }
  return (
    <CampaignsDialog
      name={name}
      initial={initial.value}
      pending={action.pending}
      error={action.error}
      onClose={onClose}
      onSave={campaignIds => void action.run(() => lifecycle.setCampaigns(id, campaignIds)).then(result => {
        if (result.ok) { if (result.answer.inCampaign) onClose(); else onGone(); }
      })}
    />
  );
}

type Pane = { kind: "preview" } | { kind: "acquire" };

function DetailPane({ inCompendium, catalog, id, row, fixedKind, pane, setPane, onOpen, onEdit, onGone, onReset, onPick, pickLabel, canAcquire, onAcquired }: {
  inCompendium: boolean; catalog: PcCatalogAdapter; id: number; row?: PcCatalogOptionSummary; fixedKind?: PcCatalogKind; pane: Pane; setPane: (pane: Pane) => void;
  onOpen: (id: number) => void; onEdit: () => void; onGone: () => void; onReset: (saved: PcCatalogWriteResult) => void;
  onPick?: (option: PcCatalogOptionDetail) => void; pickLabel: string;
  canAcquire: boolean; onAcquired: (featureId: PcFeatureId) => void;
}) {
  const load = catalog.useDetail(id);
  if (load.status === "loading") return <p className={styles.muted} role="status">Loading option…</p>;
  if (load.status === "error" || !load.data) {
    return (
      <div role="alert">
        <p>{load.error ?? "This option is not available."}</p>
        <Button size="sm" onClick={load.retry}>Retry</Button>
      </div>
    );
  }
  const detail = load.data;
  if (pane.kind === "acquire") {
    return <AcquireOptionForm detail={detail} onDone={featureId => { setPane({ kind: "preview" }); onAcquired(featureId); }} onCancel={() => setPane({ kind: "preview" })} />;
  }
  // The search row is the visibility state the host last read; never flipped locally.
  const hidden = row?.placement?.hidden ?? detail.placement?.hidden ?? false;
  return (
    <div className={styles.detailWrap}>
      <OptionPreview detail={detail} fixedKind={fixedKind} onOpenReference={reference => onOpen(reference.id)} />
      {inCompendium && !onPick && <RelatedEffects kind="option" id={detail.id} name={detail.name} />}
      <div className={styles.actions}>
        {onPick ? (
          <Button variant="primary" onClick={() => onPick(detail)}>{pickLabel} {detail.name}</Button>
        ) : canAcquire && (
          <Button variant="primary" onClick={() => setPane({ kind: "acquire" })}>Add to character</Button>
        )}
        {catalog.canAuthor && !onPick && (
          <>
            {/* Any option is edited in place; an imported one then reads "Edited" and can be reset. */}
            <Button size="sm" onClick={onEdit}>Edit {detail.name}</Button>
            <HideShowButton catalog={catalog} id={detail.id} hidden={hidden} name={detail.name} kind={detail.kind} />
            <OptionLifecycleMenu catalog={catalog} detail={detail} onOpen={onOpen} onGone={onGone} onReset={onReset} />
          </>
        )}
      </div>
      {!onPick && catalog.lifecycle?.useUsage && <OptionUsage useUsage={catalog.lifecycle.useUsage} id={detail.id} />}
    </div>
  );
}

function OptionUsage({ useUsage, id }: { useUsage: NonNullable<PcCatalogLifecycle["useUsage"]>; id: number }) {
  const { data, status, error } = useUsage(id);
  return <UsagePanel usage={data} loading={status === "loading"} error={status === "error" ? error ?? "Could not load what uses this option." : undefined} />;
}

/**
 * Lookup of visible catalog options, assigned or not (surfaces U9). Preview has no side effects;
 * adding to the character, picking for a build editor and GM authoring are separate explicit actions.
 */
export function OptionLibrary({
  mode, layout = "medium", filter = {}, onPick, pickLabel = "Select", onAcquired,
  selectedId, onSelect, renderLayout,
}: OptionLibraryProps) {
  const catalog = usePcCatalogAdapter();
  const sheetAdapter = useContext(PcSheetAdapterContext);
  const [filters, setFilters] = useState<OptionFilterState>(EMPTY_OPTION_FILTERS);
  const [offset, setOffset] = useState(0);
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [localSelected, setLocalSelected] = useState<number | null>(null);
  const selected = selectedId === undefined ? localSelected : selectedId;
  const setSelected = onSelect ?? setLocalSelected;
  /** The list control that opened the detail. Following references changes `selected`, not this. */
  const [opener, setOpener] = useState<number | "new" | null>(null);
  const [pane, setPane] = useState<Pane>({ kind: "preview" });
  // The Compendium's URL names the option in edit mode; a host without one keeps it here.
  const url = useOptionEditUrl();
  const [localEditing, setLocalEditing] = useState<number | "new" | null>(null);
  const requested = onSelect ? url.editing : localEditing;
  // Only a GM edits, and never from a picker: anyone else's edit URL reads as the option itself.
  const authoring = catalog?.canAuthor === true && !onPick;
  const editing = authoring ? requested : null;
  const startEdit = onSelect ? url.edit : (target: number | "new") => {
    setLocalEditing(target);
    if (target !== "new") setLocalSelected(target);
  };
  /** Shows an option, or none, outside edit mode. While editing, the URL change also selects. */
  const show = (id: number | null) => {
    if (editing === null) setSelected(id);
    else if (onSelect) url.end(id);
    else {
      setLocalEditing(null);
      setLocalSelected(id);
    }
  };
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const noteRepairs = (saved: PcCatalogWriteResult) => setRepaired(repairedBy(saved.name, saved.renamed));
  const [seenSelected, setSeenSelected] = useState(selected);

  if (selected !== seenSelected) {
    setSeenSelected(selected);
    setPane({ kind: "preview" });
  }

  const activeKind = filter.kind ?? (filters.kind || undefined);
  const query = sanitizeQueryForKind({
    q: filters.q.trim() || undefined,
    kind: activeKind,
    source: filter.source ?? (filters.source.trim() || undefined),
    origin: filters.origin || undefined,
    level: filter.level ?? (filters.level ? Number(filters.level) : undefined),
    family: filter.family ?? (filters.family.trim() || undefined),
    parentId: filter.parentId ?? filters.parent?.id,
    edition: filter.edition,
    limit: PAGE_SIZE,
    offset,
  });
  if (filter.parentId !== undefined && (activeKind === "subclass" || activeKind === "lineage")) {
    query.parentId = filter.parentId;
  }
  const page = catalog?.useSearch(query, { enabled: !!catalog });
  const libraryRef = useRef<HTMLDivElement>(null);
  /**
   * Compact layout swaps the list for the detail and back, removing the focused control. Focus then
   * moves to the detail, or back to the row (or "New option") it came from, else the search box.
   */
  const pendingFocus = useRef<{ to: "detail" } | { to: "list"; from: number | "new" } | null>(null);
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    const root = libraryRef.current;
    if (!target || !root) return;
    pendingFocus.current = null;
    const found = target.to === "detail"
      ? root.querySelector<HTMLElement>("[data-option-detail]")
      : root.querySelector<HTMLElement>(target.from === "new" ? "[data-new-option]" : `[data-option-row="${target.from}"]`)
        ?? root.querySelector<HTMLElement>("input[type=search]");
    found?.focus();
  });

  const isBrowserActive = useContext(BrowserActiveContext);
  const sheet = mode === "assign" ? sheetAdapter?.sheet : undefined;
  const acquired = sheet ? acquiredCatalogIds(sheet) : new Set<number>();
  const rows = page?.data?.rows ?? [];
  const shown = unassignedOnly ? rows.filter(row => !acquired.has(row.id)) : rows;
  const compact = layout === "compact";
  const open = () => {
    if (compact) pendingFocus.current = { to: "detail" };
  };

  const stepOption = (delta: 1 | -1) => {
    if (!page || page.status !== "ready" || shown.length === 0) return false;
    const index = shown.findIndex(row => row.id === selected);
    const nextIndex = index === -1
      ? (delta > 0 ? 0 : shown.length - 1)
      : Math.max(0, Math.min(shown.length - 1, index + delta));
    const next = shown[nextIndex];
    if (!next) return false;
    show(next.id);
    libraryRef.current?.querySelector<HTMLElement>(`[data-option-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
  };

  useKeyboardShortcuts({
    id: "compendium-options-actions",
    title: "Compendium",
    priority: 11,
    enabled: Boolean(catalog && page) && mode === "library" && isBrowserActive && editing === null,
    shortcuts: [
      ...(page?.status === "ready" && shown.length > 0
        ? [
            {
              id: "compendium-options-next",
              bindings: [{ key: "j" }],
              label: "Select next option",
              section: "view" as const,
              action: () => stepOption(1),
            },
            {
              id: "compendium-options-prev",
              bindings: [{ key: "k" }],
              label: "Select previous option",
              section: "view" as const,
              action: () => stepOption(-1),
            },
          ]
        : []),
      ...(authoring
        ? [
            {
              id: "compendium-new-option",
              bindings: [{ key: "n" }],
              label: "New option",
              section: "view" as const,
              action: () => {
                open();
                startEdit("new");
                setOpener("new");
              },
            },
          ]
        : []),
    ],
  });

  if (!catalog || !page) return <p className={styles.muted}>Option lookup is not available here.</p>;

  const canAcquire = mode === "assign" && !!sheetAdapter?.context.capabilities.editBuild && !onPick;
  const acquiredOnPage = rows.filter(row => acquired.has(row.id)).length;
  const total = page.data?.total ?? 0;
  const changeFilters = (next: OptionFilterState) => {
    setFilters(next);
    setOffset(0);
  };
  const filtered = filters.q.trim() !== "" || activeOptionFilterCount(filters, false) > 0;
  const showingDetail = selected !== null || editing !== null;
  const back = () => {
    pendingFocus.current = { to: "list", from: opener ?? (editing === "new" ? "new" : selected ?? "new") };
    show(null);
    setOpener(null);
  };

  const toolbar = (
    <>
      {authoring && <OptionUnsavedBar catalog={catalog} target={editing} onResume={target => { open(); startEdit(target); }} />}
      <BrowserToolbar
        label="Find options"
        search={{ value: filters.q, onChange: q => changeFilters({ ...filters, q }), placeholder: "Search options", label: "Search options by name or text", maxLength: 128 }}
        activeCount={activeOptionFilterCount(filters, unassignedOnly)}
        resultLabel={page.status === "ready" ? `${total} option${total === 1 ? "" : "s"}` : page.status === "loading" ? "Searching…" : ""}
        onClear={filtered ? () => changeFilters(EMPTY_OPTION_FILTERS) : undefined}
        actions={authoring ? (
          <Button size="sm" data-new-option="" title="New option (n)" aria-keyshortcuts="n" onClick={() => { open(); startEdit("new"); setOpener("new"); }}>New option</Button>
        ) : undefined}
      >
        <OptionFilters
          catalog={catalog}
          filters={filters}
          fixed={filter}
          onChange={changeFilters}
          unassignedOnly={sheet ? { value: unassignedOnly, onChange: setUnassignedOnly } : undefined}
        />
      </BrowserToolbar>
    </>
  );

  const list = (
    <>
      <BrowserListStatus
        plural="options"
        loading={page.status === "loading"}
        failed={page.status === "error" ? { message: page.error ?? "Could not load options.", onRetry: page.retry } : undefined}
        noMatch={page.status === "ready" && rows.length === 0}
      />
      {page.status === "ready" && unassignedOnly && acquiredOnPage > 0 && (
        <p className={styles.muted}>{acquiredOnPage} already acquired on this page.</p>
      )}
      {page.status === "ready" && rows.length > 0 && shown.length === 0 && (
        <p className={browserStyles.status}>Nothing unassigned on this page.</p>
      )}
      {page.status === "ready" && shown.length > 0 && (
        <ul className={`${browserStyles.list} ${styles.optionList}`} aria-label="Options" onKeyDown={moveRowFocus}>
          {shown.map(row => {
            const current = selected === row.id && editing !== "new";
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className={`${browserStyles.row} ${browserStyles.rowButton} ${current ? browserStyles.rowSelected : ""}`}
                  data-option-row={row.id}
                  aria-current={current ? "true" : undefined}
                  onClick={() => { open(); show(row.id); setOpener(row.id); setPane({ kind: "preview" }); }}
                >
                  <span className={browserStyles.rowName}>
                    <span className={styles.optionName}>{row.name}</span>
                    <OriginBadge origin={row.origin} />
                    {acquired.has(row.id) && <Badge tone="info" appearance="outline">Already acquired</Badge>}
                    {catalog.canAuthor && row.placement?.campaignIds !== undefined && <Badge appearance="outline">Some campaigns</Badge>}
                    {catalog.canAuthor && row.placement?.hidden && <Badge tone="warning" appearance="outline">Hidden</Badge>}
                  </span>
                  <span className={browserStyles.rowMeta}>{formatOptionMeta(row, activeKind)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {page.status === "ready" && total > PAGE_SIZE && (
        <nav className={`${styles.pager} ${styles.optionPager}`} aria-label="Option pages">
          <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous page</Button>
          <span className={styles.muted}>{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}</span>
          <Button size="sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next page</Button>
        </nav>
      )}
    </>
  );

  const gone = () => { show(null); setOpener(null); };
  const shownDetail = editing !== null ? (
    <OptionEditorPane
      key={editing}
      catalog={catalog}
      target={editing}
      onEnd={saved => {
        if (saved) noteRepairs(saved);
        show(saved?.id ?? selected);
      }}
      actions={(edited, dirty) => (
        <OptionLifecycleMenu
          catalog={catalog}
          detail={edited}
          dirty={dirty}
          onOpen={id => { dropOptionSlot(); show(id); }}
          onReset={saved => { dropOptionSlot(); noteRepairs(saved); show(edited.id); }}
          onGone={() => { dropOptionSlot(); gone(); }}
        />
      )}
    />
  ) : selected !== null ? (
    <DetailPane
      inCompendium={mode === "library" && !!onSelect}
      key={selected}
      catalog={catalog}
      id={selected}
      row={rows.find(row => row.id === selected)}
      fixedKind={activeKind}
      pane={pane}
      setPane={setPane}
      onOpen={id => { open(); setSelected(id); setPane({ kind: "preview" }); }}
      onEdit={() => { open(); startEdit(selected); }}
      onGone={gone}
      onReset={noteRepairs}
      onPick={onPick}
      pickLabel={pickLabel}
      canAcquire={canAcquire}
      onAcquired={featureId => onAcquired?.(featureId)}
    />
  ) : <p className={browserStyles.selectPrompt}>Choose an option to preview it.</p>;
  const detail = <><RenameNotice repaired={repaired} onDismiss={() => setRepaired(null)} />{shownDetail}</>;

  // eslint-disable-next-line react-hooks/refs -- `close` is an event handler, not called during render
  if (renderLayout) return renderLayout({ toolbar, list, detail, showingDetail, close: back });
  const finder = <div className={`${browserStyles.listPane} ${styles.optionFinder}`}>{toolbar}{list}</div>;

  if (compact) {
    return (
      <div ref={libraryRef} className={styles.library} data-layout="compact">
        {showingDetail ? (
          <>
            <Button size="sm" variant="ghost" onClick={back}>Back to options</Button>
            <div data-option-detail="" tabIndex={-1} role="region" aria-label="Option detail">{detail}</div>
          </>
        ) : finder}
      </div>
    );
  }
  return (
    <div ref={libraryRef} className={`${styles.library} ${styles.split}`}>
      {finder}
      <div className={styles.detailPane}>{detail}</div>
    </div>
  );
}
