import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  PC_CATALOG_KINDS, type PcCatalogEdition, type PcCatalogKind, type PcCatalogOptionDetail, type PcCatalogOptionSummary, type PcCatalogWriteResult,
} from "shared/DTO/pcCatalog/types.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { pcSubclassLevel } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { validatePcCatalogCreate, validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { useEditorLibrary } from "../../../api/query/useLibrary.js";
import { NARROW_BROWSER_QUERY } from "../../browser/BrowserLayout.js";
import type { PcCatalogAdapter, PcCatalogWriteOutcome } from "../../pcSheet/catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "../../pcSheet/features/buildChanges.js";
import { isGlobalRow, PROGRESSION_KINDS } from "../../pcSheet/features/OptionAuthoringForm.js";
import { AddToList } from "../../sheetEditor/AddToList.js";
import { placeIssues } from "../../sheetEditor/issues.js";
import { LiveSelect, LiveSpecField, LiveTokenList } from "../../sheetEditor/live/LiveField.js";
import { PlacementFields } from "../../sheetEditor/PlacementFields.js";
import { hasOpenInput, patchFor, SheetEditContext } from "../../sheetEditor/SheetEditContext.js";
import { SheetEditorToolbar, handleSheetEditorKeyDown, useSheetHistory } from "../../sheetEditor/SheetEditorToolbar.js";
import { createSheetDraftReducer, type SheetDraftAction } from "../../sheetEditor/sheetDraft.js";
import { useOpenEditor } from "../../sheetEditor/useOpenEditor.js";
import { enclosingIds, ISSUE_PLACEMENT, issueFieldId } from "./model/issueTargets.js";
import { draftToInput, knownInput, type OptionDraft, type OptionModes } from "./model/optionDraft.js";
import { familyTokens, kindPatch, LEVEL, NAME, sourceField } from "./model/optionFields.js";
import { ChoiceListEditor } from "./ChoiceListEditor.js";
import { ClassTable, type InlineCreation } from "./ClassTable.js";
import { addFeature } from "./classTableModel.js";
import { Group, Line } from "./EditorParts.js";
import { LinkFields, ParentField } from "./LinkFields.js";
import { linkName, OptionLinksContext, type OptionEditApi, type OptionLinks } from "./OptionEditContext.js";
import {
  currentOptionSlot, dropOptionSlot, startOptionSlot, updateOptionSlot, type OptionDraftSlot, type OptionDraftState, type OptionSaveProgress,
} from "./optionDraftStore.js";
import { optionConflictMessage } from "./optionConflict.js";
import { RulesFields } from "./RulesFields.js";
import { SpellListTab } from "./SpellListTab.js";
import { TextRows } from "./TextRows.js";
import styles from "./OptionEditor.module.css";

const reduceDraft = createSheetDraftReducer<OptionDraft, OptionModes>();

const KINDS = PC_CATALOG_KINDS.map(value => ({ value, label: CATALOG_KIND_LABELS[value] }));
const EDITIONS = [{ value: "", label: "any edition" }, { value: "2024", label: "2024" }, { value: "2014", label: "2014" }];

/** What the server would refuse, found before sending. Metadata this client does not know is the server's to judge. */
function findIssues({ target, placement }: OptionDraftSlot, draft: OptionDraft, globalOnly: boolean, links: OptionLinks["links"]): WriteIssue[] {
  const targets = [draft.parentId, ...draft.references.map(({ optionId }) => optionId), ...draft.choices.flatMap(choice => "optionIds" in choice ? choice.optionIds : []),
    ...[...draft.sections, ...draft.prerequisites ?? []].flatMap(({ requiresOptionIds = [] }) => requiresOptionIds)];
  const outside = globalOnly ? [...new Set(targets)].filter((id): id is number => id !== undefined && links[id]?.campaignOnly === true) : [];
  if (outside.length > 0) {
    const names = outside.map(id => linkName(links, id)).join(", ");
    return [{ path: "references", message: `${names} ${outside.length === 1 ? "is" : "are"} not in every campaign. Remove the link or limit this option to the campaign.` }];
  }
  const checked = target === "new" ? validatePcCatalogCreate({ ...knownInput(draft), placement }) : validatePcCatalogOption(knownInput(draft));
  return checked.ok ? [] : checked.issues;
}

/** A feature created from the Class table goes where its class is, and is hidden from players like it. */
function featurePlacement(record: PcCatalogOptionDetail | undefined): CompendiumPlacement {
  const placement = record?.placement;
  if (!placement || placement.campaignId === null) return { campaignIds: null, hidden: placement?.libraryHidden ?? placement?.hidden ?? true };
  return { campaignIds: placement.campaignIds ?? [placement.campaignId], hidden: placement.hidden };
}

type EditorView = "option" | "spells";
const VIEWS: ReadonlyArray<{ value: EditorView; label: string }> = [{ value: "option", label: "Option" }, { value: "spells", label: "Spell list" }];

/** The editor's two views of a stored class or subclass: its fields, and its spell list. */
function ViewTabs({ value, onChange, ids }: { value: EditorView; onChange: (view: EditorView) => void; ids: Record<EditorView, { tab: string; panel: string }> }) {
  return (
    <div className={styles.tabs} role="tablist" aria-label="Editor views">
      {VIEWS.map((view, index) => (
        <button
          key={view.value}
          id={ids[view.value].tab}
          type="button"
          role="tab"
          className={styles.tab}
          aria-selected={value === view.value}
          aria-controls={ids[view.value].panel}
          tabIndex={value === view.value ? 0 : -1}
          onClick={() => onChange(view.value)}
          onKeyDown={event => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const next = VIEWS[(index + 1) % VIEWS.length];
            onChange(next.value);
            document.getElementById(ids[next.value].tab)?.focus();
          }}
        >
          {view.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Create or edit a catalog option: the toolbar and save rules of the other sheet editors over one
 * form of live fields, drawn the same for a mouse and a finger. The draft lives in the option draft
 * store. An edit replaces the stored option whole, starting from its authoring copy.
 */
export function OptionEditor({ slot, catalog, viewer, actions, onCancel, onSaved }: {
  slot: OptionDraftSlot;
  catalog: PcCatalogAdapter;
  viewer: ItemViewer;
  /** The stored option's own actions, given whether the draft has changes. */
  actions?: (dirty: boolean) => ReactNode;
  onCancel: () => void;
  onSaved: (option: PcCatalogWriteResult | undefined) => void;
}) {
  useEditorLibrary();
  const { serial, target, record, state, save: progress, buffer, placement, links } = slot;
  const isNew = target === "new";
  const campaigns = useCampaignList();
  const narrow = useMediaQuery(NARROW_BROWSER_QUERY);
  const saving = progress.pending;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const {
    activeId, open, close, closeTo, switchTo, commitRef, takeFocus, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, focusLive,
    pendingLive, carriedId, bufferApi, settle, unapplied, settleLive, pruneLive,
  } = useOpenEditor({ buffer, saving, presentation: "live" });

  // The store holds the latest draft, so several commits in one event build on each other.
  const latest = useCallback((): OptionDraftState => {
    const current = currentOptionSlot();
    return current?.serial === serial ? current.state : state;
  }, [serial, state]);
  const dispatch = useCallback((action: SheetDraftAction<OptionDraft, OptionModes>) => {
    const current = latest();
    const next = reduceDraft(current, action);
    if (next === current) return;
    pruneLive(next.draft, next.modes);
    updateOptionSlot(serial, () => ({ state: next }));
  }, [latest, pruneLive, serial]);
  const commit = useCallback<OptionEditApi["commit"]>((patch, modes) => {
    if (saving) return "The option is being saved.";
    dispatch({ type: "commit", patch: patchFor(patch, latest().draft), modes });
    return undefined;
  }, [dispatch, latest, saving]);
  const setProgress = (save: OptionSaveProgress) => updateOptionSlot(serial, () => ({ save }));

  const api = useMemo<OptionEditApi>(() => ({
    draft: state.draft, modes: state.modes, activeId, narrow, presentation: "live", open, close, closeTo, switchTo, commit, commitRef, takeFocus,
    viewer, buffer: bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
  }), [
    state.draft, state.modes, activeId, narrow, open, close, closeTo, switchTo, commit, commitRef, takeFocus,
    viewer, bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
  ]);
  // The stored option as it is now: "Available in…" or a write elsewhere can change it while the draft is open.
  const live = catalog.useDetail(isNew ? null : target).data ?? record ?? undefined;
  const parentId = state.draft.kind === "subclass" ? state.draft.parentId ?? null : null;
  const parent = catalog.useDetail(parentId).data;
  const globalOnly = isNew ? placement.campaignIds === null : live?.placement ? live.placement.campaignId === null : catalog.campaignId === null;
  const linkApi = useMemo<OptionLinks>(() => ({
    links,
    globalOnly,
    storedChoices: state.base.draft.choices,
    remember: option => updateOptionSlot(serial, current => ({
      links: { ...current.links, [option.id]: { name: option.name, kind: option.kind, campaignOnly: !isGlobalRow(option) } },
    })),
  }), [links, globalOnly, serial, state.base.draft.choices]);

  const [checked, setChecked] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(progress.rejected !== undefined);
  const rejection = progress.rejected?.state === state ? progress.rejected : undefined;
  const found = rejection?.issues ?? (checked ? findIssues(slot, state.draft, globalOnly, links) : []);
  const issues = placeIssues(found, state.draft, ISSUE_PLACEMENT);
  const [view, setView] = useState<EditorView>("option");
  const [pendingJump, setPendingJump] = useState<string>();
  const jump = (path: string) => {
    const { draft, modes } = latest();
    const id = issueFieldId(path, draft, modes);
    if (!id) return;
    // The fields are on the Option view; from the Spell list, the focus waits until it shows.
    if (view === "option") enclosingIds(id).some(candidate => focusLive(candidate, true));
    else {
      setView("option");
      setPendingJump(id);
    }
  };
  useEffect(() => {
    if (pendingJump === undefined || view !== "option") return;
    setPendingJump(undefined);
    enclosingIds(pendingJump).some(candidate => focusLive(candidate, true));
  }, [pendingJump, view, focusLive]);
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  /** Keeps editing the stored option, as a new unchanged draft. */
  const restart = useCallback((detail: PcCatalogOptionDetail) => {
    const current = currentOptionSlot();
    if (current?.serial !== serial || detail.authoring === undefined) return false;
    const { owner, campaignId, campaignName } = current;
    startOptionSlot({ owner, campaignId, campaignName, target: current.target, record: detail });
    return true;
  }, [serial]);

  /**
   * Saves the draft. `stay`: an answer with the saved option keeps it open for editing (the Class
   * table's inline creation); a rename still ends the edit, so its notice shows. Resolves with why
   * nothing was saved, or null.
   */
  const save = async ({ stay = false, explicit = true } = {}): Promise<string | null> => {
    if (saving) return "The option is being saved.";
    if (!settle()) return "Finish the open field first.";
    if (settleLive(latest, result => result.ok ? commit(result.patch as Partial<OptionDraft>, result.modes as Partial<OptionModes> | undefined) : result.message) > 0) {
      return "A field holds text that cannot be applied.";
    }
    const current = latest();
    if (!current.dirty && !isNew) return null;
    const problems = findIssues(slot, current.draft, globalOnly, links);
    setChecked(problems.length > 0);
    if (problems.length > 0) {
      setProgress({ pending: false, error: null });
      setIssuesOpen(true);
      jump(problems[0].path);
      return `Fix ${problems.length === 1 ? "the issue" : `${problems.length} issues`} listed above first.`;
    }
    const input = draftToInput(current.draft);
    let outcome: PcCatalogWriteOutcome;
    if (target === "new") {
      setProgress({ pending: true, error: null });
      outcome = await catalog.create({ ...input, placement });
    } else {
      // A refresh can update live while this draft is parked. Only the original or warned revision counts.
      const expectedRevision = (explicit ? progress.warnedRevision : undefined) ?? record?.revision;
      if (expectedRevision === undefined) {
        const error = "Not saved. Reopen the option to load its revision.";
        setProgress({ pending: false, error });
        return error;
      }
      setProgress({ pending: true, error: null });
      outcome = await catalog.update(target, { ...input, expectedRevision });
    }
    if (outcome.kind === "ok") {
      if (stay && mounted.current && outcome.detail && !outcome.detail.renamed?.total && restart(outcome.detail)) return null;
      // After the GM moved to another option, the save only clears the kept draft.
      if (mounted.current) onSaved(outcome.detail);
      else if (currentOptionSlot()?.serial === serial) dropOptionSlot();
      return null;
    }
    if (outcome.kind === "invalid") {
      setProgress({ pending: false, error: "Not saved.", rejected: { issues: outcome.issues, state: current } });
      setIssuesOpen(true);
      if (mounted.current && outcome.issues.length > 0) jump(outcome.issues[0].path);
      return outcome.issues.map(issue => issue.message).join(" ") || "The server refused it.";
    }
    if (outcome.kind === "failed" && outcome.conflict && record?.authoring) {
      const error = optionConflictMessage(record.authoring, outcome.conflict);
      setProgress({ pending: false, error, warnedRevision: outcome.conflict.revision });
      return error;
    }
    const error = outcome.kind === "failed" ? outcome.message
      // The host answers this way too when the section closed while the write was under way.
      : mounted.current ? "This option is no longer available."
      : "This page closed before the answer came, so the option may already be saved. Check the list before saving again.";
    setProgress({ pending: false, error });
    return error;
  };

  // An unchanged draft follows the stored option when it changes elsewhere (a rename repaired its
  // text). Revisions only rise, so a read older than the draft's own option never replaces it.
  const liveRevision = live?.revision;
  const untouched = !state.dirty && !hasOpenInput(buffer) && state.history.past.length === 0 && state.history.future.length === 0 && !saving;
  useEffect(() => {
    if (untouched && live && liveRevision !== undefined && liveRevision > (record?.revision ?? Infinity)) restart(live);
  }, [untouched, live, record, liveRevision, restart]);

  const featureKind = PROGRESSION_KINDS[state.draft.kind];
  const inline: InlineCreation | undefined = isNew || !featureKind ? undefined : {
    create: async ({ name, text, level }) => {
      const { draft: current } = latest();
      const outcome = await catalog.create({
        kind: featureKind, name, source: current.source, ...(current.edition ? { edition: current.edition } : {}), level,
        sections: [{ text }], parentId: target, placement: featurePlacement(live),
      });
      if (outcome.kind === "ok" && outcome.detail) return { ok: true, option: outcome.detail };
      return {
        ok: false,
        message: outcome.kind === "invalid" ? outcome.issues.map(issue => issue.message).join(" ")
          : outcome.kind === "failed" ? outcome.message
          : outcome.kind === "unavailable" ? "This option is no longer available."
          : "The feature was saved, but this page could not read it back. Add it with Find feature.",
      };
    },
    link: (option: PcCatalogOptionSummary, level: number) => {
      linkApi.remember(option);
      dispatch({ type: "commit", patch: { references: addFeature(latest().draft.references, option.id, level) } });
    },
    save: explicit => save({ stay: true, explicit }),
  };
  const viewIds = {
    option: { tab: useId(), panel: useId() },
    spells: { tab: useId(), panel: useId() },
  };
  const listable = !isNew && (state.draft.kind === "class" || state.draft.kind === "subclass");
  const shownView = listable ? view : "option";

  const { step, undoRef, redoRef } = useSheetHistory({ saving, settle, apply: type => dispatch({ type }) });
  const dismissConfirm = () => {
    setConfirming(false);
    window.requestAnimationFrame(() => cancelRef.current?.focus());
  };
  const cancel = () => {
    if (!settle()) return;
    if (latest().dirty) setConfirming(true);
    else onCancel();
  };
  const { draft } = state;
  return (
    <SheetEditContext value={api}>
      <OptionLinksContext value={linkApi}>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
        <div
          className={styles.editor}
          onKeyDown={event => handleSheetEditorKeyDown(event, { step, confirming, dismissConfirm, captureEscape: false, closeEditor: () => close(true) })}
        >
          <SheetEditorToolbar
            title={<h3 className={styles.name}><LiveSpecField spec={NAME} /></h3>}
            heading={isNew ? "New option" : "Editing"}
            dirty={state.dirty}
            changes={state.history.past.length}
            issues={issues}
            issuesOpen={issuesOpen}
            onToggleIssues={() => setIssuesOpen(value => !value)}
            onOpenIssue={jump}
            alert={progress.error ?? (issues.length > 0 ? `Not saved. Fix ${issues.length} ${issues.length === 1 ? "issue" : "issues"} first.` : null)}
            saving={saving}
            unapplied={unapplied}
            canSave={(state.dirty || pendingLive.length > 0 || isNew) && !saving && unapplied === 0}
            canUndo={state.history.past.length > 0}
            canRedo={state.history.future.length > 0}
            onStep={step}
            undoRef={undoRef}
            redoRef={redoRef}
            onCancel={cancel}
            cancelRef={cancelRef}
            onSave={() => void save()}
            confirmDiscard={confirming ? { name: draft.name || (isNew ? "the new option" : "this option"), onDiscard: onCancel, onKeep: dismissConfirm } : null}
            keepRef={keepRef}
          >
            {actions?.(state.dirty)}
          </SheetEditorToolbar>
          {isNew ? (
            <PlacementFields noun="option" campaigns={campaigns} currentId={catalog.campaignId} placement={placement} disabled={saving}
              onChange={next => updateOptionSlot(serial, () => ({ placement: next }))} />
          ) : (
            <p className={styles.hint}>Characters that already have this option keep what they acquired until it is refreshed.</p>
          )}
          {listable && <ViewTabs value={shownView} onChange={setView} ids={viewIds} />}
          {shownView === "spells" && viewer.isGm ? (
            <div id={viewIds.spells.panel} role="tabpanel" aria-labelledby={viewIds.spells.tab}>
              <SpellListTab optionId={target as number} name={draft.name} viewer={viewer} />
            </div>
          ) : (
            <div id={viewIds.option.panel} className={styles.editor} {...(listable ? { role: "tabpanel", "aria-labelledby": viewIds.option.tab } : {})}>
            <Group legend="Identity">
              <Line label="Kind"><LiveSelect id="kind" label="Kind" value={draft.kind} options={KINDS} onChange={kind =>
                commit(kindPatch(kind as PcCatalogKind, draft, draft.parentId === undefined ? undefined : links[draft.parentId]?.kind))} /></Line>
              <Line label="Source">
                <LiveSpecField spec={sourceField()} />
                <LiveSelect id="edition" label="Edition" value={draft.edition ?? ""} options={EDITIONS} onChange={edition => commit({ edition: (edition || undefined) as PcCatalogEdition | undefined })} />
              </Line>
              <Line label="Level"><LiveSpecField spec={LEVEL} /></Line>
              <Line label="Families"><LiveTokenList spec={familyTokens()} /><AddToList kind="featureFamily" listName="option families" codes={draft.families ?? []} /></Line>
            </Group>
            <ParentField />
            {featureKind && (
              <Group legend="Class table">
                <ClassTable
                  featureKind={featureKind}
                  entryLevel={parent && pcSubclassLevel(parent.references, parent.metadata.subclassEntryLevel)}
                  parentName={parent?.name}
                  inline={inline}
                  unsaved="Save this option to create new features in it."
                />
              </Group>
            )}
            <TextRows list="sections" legend="Text" noun="Section" />
            <TextRows list="prerequisites" legend="Prerequisites" noun="Prerequisite" />
            <RulesFields />
            <ChoiceListEditor />
            <LinkFields />
            </div>
          )}
        </div>
      </OptionLinksContext>
    </SheetEditContext>
  );
}
