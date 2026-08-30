import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PC_CATALOG_KINDS, type PcCatalogEdition, type PcCatalogKind, type PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogCreate, validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { useEditorLibrary } from "../../../api/query/useLibrary.js";
import { NARROW_BROWSER_QUERY } from "../../browser/BrowserLayout.js";
import type { PcCatalogAdapter } from "../../pcSheet/catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "../../pcSheet/features/buildChanges.js";
import { isGlobalRow } from "../../pcSheet/features/OptionAuthoringForm.js";
import { AddToList } from "../../sheetEditor/AddToList.js";
import { placeIssues } from "../../sheetEditor/issues.js";
import { LiveSelect, LiveSpecField, LiveTokenList } from "../../sheetEditor/live/LiveField.js";
import { PlacementFields } from "../../sheetEditor/PlacementFields.js";
import { SheetEditContext } from "../../sheetEditor/SheetEditContext.js";
import { SheetEditorToolbar, handleSheetEditorKeyDown, useSheetHistory } from "../../sheetEditor/SheetEditorToolbar.js";
import { createSheetDraftReducer, type SheetDraftAction } from "../../sheetEditor/sheetDraft.js";
import { useOpenEditor } from "../../sheetEditor/useOpenEditor.js";
import { enclosingIds, ISSUE_PLACEMENT, issueFieldId } from "./model/issueTargets.js";
import { draftToInput, knownInput, type OptionDraft, type OptionModes } from "./model/optionDraft.js";
import { familyTokens, kindPatch, LEVEL, NAME, sourceField } from "./model/optionFields.js";
import { ChoiceListEditor } from "./ChoiceListEditor.js";
import { Group, Line } from "./EditorParts.js";
import { LinkFields, ParentField } from "./LinkFields.js";
import { linkName, OptionLinksContext, type OptionEditApi, type OptionLinks } from "./OptionEditContext.js";
import { currentOptionSlot, dropOptionSlot, updateOptionSlot, type OptionDraftSlot, type OptionDraftState, type OptionSaveProgress } from "./optionDraftStore.js";
import { RulesFields } from "./RulesFields.js";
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
  onSaved: (option: PcCatalogOptionDetail | undefined) => void;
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
    dispatch({ type: "commit", patch, modes });
    return undefined;
  }, [dispatch, saving]);
  const setProgress = (save: OptionSaveProgress) => updateOptionSlot(serial, () => ({ save }));

  const api = useMemo<OptionEditApi>(() => ({
    draft: state.draft, modes: state.modes, activeId, narrow, presentation: "live", open, close, closeTo, switchTo, commit, commitRef, takeFocus,
    viewer, buffer: bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
  }), [
    state.draft, state.modes, activeId, narrow, open, close, closeTo, switchTo, commit, commitRef, takeFocus,
    viewer, bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
  ]);
  const globalOnly = isNew ? placement.campaignIds === null : record?.placement ? record.placement.campaignId === null : catalog.campaignId === null;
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
  const jump = (path: string) => {
    const { draft, modes } = latest();
    const id = issueFieldId(path, draft, modes);
    if (id) enclosingIds(id).some(candidate => focusLive(candidate, true));
  };
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  const save = async () => {
    if (saving || !settle()) return;
    if (settleLive(latest, result => result.ok ? commit(result.patch as Partial<OptionDraft>, result.modes as Partial<OptionModes> | undefined) : result.message) > 0) return;
    const current = latest();
    if (!current.dirty && !isNew) return;
    const problems = findIssues(slot, current.draft, globalOnly, links);
    setChecked(problems.length > 0);
    if (problems.length > 0) {
      setProgress({ pending: false, error: null });
      setIssuesOpen(true);
      jump(problems[0].path);
      return;
    }
    setProgress({ pending: true, error: null });
    const input = draftToInput(current.draft);
    const outcome = target === "new" ? await catalog.create({ ...input, placement }) : await catalog.update(target, input);
    if (outcome.kind === "ok") {
      // After the GM moved to another option, the save only clears the kept draft.
      if (mounted.current) onSaved(outcome.detail);
      else if (currentOptionSlot()?.serial === serial) dropOptionSlot();
    } else if (outcome.kind === "invalid") {
      setProgress({ pending: false, error: "Not saved.", rejected: { issues: outcome.issues, state: current } });
      setIssuesOpen(true);
      if (mounted.current && outcome.issues.length > 0) jump(outcome.issues[0].path);
    } else {
      setProgress({ pending: false, error: outcome.kind === "failed" ? outcome.message
        // The host answers this way too when the section closed while the write was under way.
        : mounted.current ? "This option is no longer available."
        : "This page closed before the answer came, so the option may already be saved. Check the list before saving again." });
    }
  };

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
          <TextRows list="sections" legend="Text" noun="Section" />
          <TextRows list="prerequisites" legend="Prerequisites" noun="Prerequisite" />
          <RulesFields />
          <ChoiceListEditor />
          <LinkFields />
        </div>
      </OptionLinksContext>
    </SheetEditContext>
  );
}
