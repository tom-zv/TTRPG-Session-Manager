import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MdContentCopy, MdEdit, MdPets, MdPlaylistAdd } from "react-icons/md";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { Spell, SpellSummary, SpellWriteResult } from "shared/domain/dnd5e/spell.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { reachesOtherCampaigns } from "../../api/query/itemCache.js";
import { OFFICIAL_KEYS } from "../../api/query/keys.js";
import { SpellApi } from "../../api/spellApi.js";
import { canReadItems } from "../../api/query/itemKeys.js";
import type { SpellMutationScope } from "../../api/query/spellCache.js";
import {
  useDeleteSpell,
  useResetSpell,
  useSetSpellCampaigns,
  useSetSpellVisibility,
  useSpell,
  useSpellIndex,
  useSpellUsage,
} from "../../api/query/useSpellQueries.js";
import type { EditLocation } from "../../hooks/useCompendiumUrl.js";
import { useSpellResolver } from "../../hooks/useSpellResolver.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import type { SpellTokenRenderer } from "../RichText/RichText.js";
import { ActionMenu, type ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { UnsavedBar, isWorthKeeping, useUnloadWarning } from "../sheetEditor/DraftSlot.js";
import { PlacementFields } from "../sheetEditor/PlacementFields.js";
import { createEditorBuffer, type EditorBuffer } from "../sheetEditor/SheetEditContext.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import { ProvenanceNote } from "../provenance/ProvenanceNote.js";
import { ProvenanceDialogs, provenanceActions } from "../provenance/provenanceActions.js";
import { RenameNotice, repairedBy, type Repaired } from "../provenance/RenameNotice.js";
import { UsagePanel } from "../provenance/UsagePanel.js";
import { AddToClassListDialog, AddToCreatureDialog } from "./AddSpellDialogs.js";
import { SpellCard } from "./SpellCard.js";
import { SpellFilters } from "./SpellFilters.js";
import { SpellList } from "./SpellList.js";
import {
  SpellEditor,
  createSpellDraftState,
  newSpellShell,
  type SpellDraftState,
  type SpellEditorHandle,
  type SpellSaveProgress,
} from "./editor/SpellEditor.js";
import { blankSpellDraft, spellToDraft } from "./editor/model/spellDraft.js";
import {
  EMPTY_SPELL_FILTERS,
  collectSpellFilterOptions,
  filterSpells,
  sortSpells,
  type SpellFilterState,
  type SpellSort,
} from "./spellFilters.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./SpellBrowser.module.css";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";

type SpellBrowserProps = {
  /** The page and tab stay mounted while hidden; load the index the first time this is shown. */
  isActive: boolean;
  /** The Compendium owns the selection and its URL (?spell=<id>). */
  selectedId: number | null;
  /** Select a spell, or clear the selection with null. */
  onSelect: (id: number | null) => void;
  /** The spell in edit mode, from the URL (?spell=<id>&edit=1, ?spell=new&from=<id>); GMs only. */
  editing: EditLocation | null;
  /** Open edit mode as a new history entry. */
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode, selecting the saved spell, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
};

/**
 * The one draft the browser keeps: it survives moving to another spell (the unsaved bar offers it
 * back), the reader remounting and the tab being hidden. `serial` remounts the editor per draft.
 */
type SpellDraftSlot = {
  serial: number;
  /** The campaign it was started in; elsewhere it stays parked until the GM returns. */
  campaignId: number | null;
  campaignName: string;
  edit: EditLocation;
  /** The account that started it; another sign-in drops it. */
  owner: string;
  /** The stored spell under the draft, or a homebrew shell (id 0) for a new one. */
  record: Spell;
  state: SpellDraftState;
  save: SpellSaveProgress;
  buffer: EditorBuffer;
  /** A new spell's campaigns and first visibility; this campaign only and hidden unless the GM changes it. */
  placement: CompendiumPlacement;
};

const sameEdit = (left: EditLocation, right: EditLocation) =>
  left.target === right.target && (left.target !== "new" || left.from === right.from);

const slotName = (slot: SpellDraftSlot) => slot.state.draft.name.trim() || (slot.edit.target === "new" ? "a new spell" : slot.record.name);
const isWorthKeepingSpell = (slot: SpellDraftSlot) => isWorthKeeping(slot) || (slot.edit.target === "new"
  && JSON.stringify(slot.placement) !== JSON.stringify(defaultPlacement(slot.campaignId)));

export const SpellBrowser: React.FC<SpellBrowserProps> = ({ isActive, selectedId, onSelect, editing: requested, onEdit, onEditEnd }) => {
  // Load the index the first time the page is shown, then keep it.
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);

  const { data: spells, isLoading, error } = useSpellIndex({ enabled: hasBeenActive });
  const viewer = useItemViewer();
  const campaign = useSelectedCampaign();
  const campaignList = useCampaignList();
  const isGm = viewer?.isGm ?? false;
  const campaignId = viewer?.campaignId ?? null;
  const owner = viewer ? `${viewer.userId}:${viewer.isGm}` : "";
  const [filters, setFilters] = useState<SpellFilterState>(EMPTY_SPELL_FILTERS);
  const [sort, setSort] = useState<SpellSort>("name");

  // Only a GM edits; a player's edit URL reads as the spell itself.
  const editing = isGm ? requested : null;
  const showingNew = editing?.target === "new";
  // The draft slot, created from the URL's edit location once its spell has loaded (the sheet never
  // edits a skeleton), and kept while it is worth keeping; otherwise dropped when edit mode ends.
  const [slot, setSlot] = useState<SpellDraftSlot | null>(null);
  const [serial, setSerial] = useState(0);
  const { data: editSpell } = useSpell(editing && editing.target !== "new" ? editing.target : null);
  const { data: fromSpell, error: fromError } = useSpell(showingNew ? editing.from : null);
  const parked = slot !== null && slot.campaignId !== campaignId;
  const slotShown = slot !== null && slot.owner === owner && !parked && editing !== null && sameEdit(slot.edit, editing);
  if (slot && slot.owner !== owner) {
    // A draft belongs to the account that started it.
    setSlot(null);
  } else if (!slotShown) {
    if (slot && !parked && !isWorthKeepingSpell(slot)) {
      setSlot(null);
    } else if (!slot && editing && viewer) {
      const record = editing.target === "new" ? (editing.from === null || fromSpell ? newSpellShell() : null) : editSpell ?? null;
      if (record) {
        setSerial(serial + 1);
        setSlot({
          serial,
          campaignId,
          campaignName: campaign?.name ?? "the shared library",
          edit: editing,
          owner,
          record,
          state: createSpellDraftState(editing.target === "new"
            ? (fromSpell ? spellToDraft(fromSpell, { duplicate: true }) : blankSpellDraft())
            : spellToDraft(record)),
          save: { pending: false, error: null },
          buffer: createEditorBuffer(),
          placement: defaultPlacement(campaignId),
        });
      }
    }
  }
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const campaignRef = useRef(campaignId);
  useLayoutEffect(() => { campaignRef.current = campaignId; }, [campaignId]);
  const slotRef = useRef(slot);
  useEffect(() => {
    slotRef.current = slot;
  }, [slot]);
  const editingRef = useRef(editing);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  useUnloadWarning(slot !== null, () => slotRef.current !== null && isWorthKeepingSpell(slotRef.current));
  const updateDraft = useCallback((serial: number, state: SpellDraftState) =>
    setSlot(current => current?.serial === serial ? { ...current, state } : current), []);
  const updateSave = useCallback((serial: number, save: SpellSaveProgress) =>
    setSlot(current => current?.serial === serial ? { ...current, save } : current), []);
  const updatePlacement = useCallback((serial: number, placement: CompendiumPlacement) =>
    setSlot(current => current?.serial === serial ? { ...current, placement } : current), []);
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const finishSave = useCallback((serial: number, saved: Spell, renamed?: RenameResult) => {
    const origin = slotRef.current;
    // A save that lands after the draft is gone (unmounted, or another account signed in) changes nothing here.
    if (!mounted.current || !origin || origin.serial !== serial) return;
    setSlot(current => current?.serial === serial ? null : current);
    setRepaired(repairedBy(saved.name, renamed));
    // After a create the URL names the new spell, in place of ?spell=new; not after a campaign switch.
    if (editingRef.current && sameEdit(origin.edit, editingRef.current)) {
      onEditEnd(campaignRef.current === origin.campaignId ? saved.id : undefined);
    }
  }, [onEditEnd]);

  const shownSlot = slotShown ? slot : null;
  const keptSlot = slot && !slotShown && slot.owner === owner && (parked || isWorthKeepingSpell(slot)) ? slot : null;
  const parkedSlot = keptSlot && keptSlot.campaignId !== campaignId ? keptSlot : null;
  // On narrow screens the editor is always in the open reader; closing the reader ends edit mode.
  const detailState = useBrowserDetail({
    selectedId: showingNew ? `new:${editing.from ?? ""}` : selectedId,
    keepOpen: shownSlot !== null,
  });
  const editorRef = useRef<SpellEditorHandle>(null);

  const [overlay, setOverlay] = useState<{ kind: SpellOverlay; spell: Spell } | null>(null);
  const selectionScope = `${owner}:${campaignId}:${selectedId}`;
  const selectionRef = useRef(selectionScope);
  useLayoutEffect(() => { selectionRef.current = selectionScope; }, [selectionScope]);
  const [seenSelection, setSeenSelection] = useState(selectionScope);
  if (selectionScope !== seenSelection) {
    setSeenSelection(selectionScope);
    setOverlay(null);
  }
  const visibility = useSetSpellVisibility();

  const deferredFilters = useDeferredValue(filters);
  const visibleSpells = useMemo(
    () => sortSpells(filterSpells(spells ?? [], deferredFilters), sort),
    [spells, deferredFilters, sort]
  );
  const filterOptions = useMemo(() => collectSpellFilterOptions(spells ?? []), [spells]);
  const selectedSummary = spells?.find(spell => spell.id === selectedId);

  const newSpellButton = isGm && (
    <CreateButton onClick={() => onEdit({ target: "new", from: null })}>
      New spell
    </CreateButton>
  );

  if (!viewer || isLoading || !hasBeenActive) return <p className={browserStyles.status}>Loading spells…</p>;
  if (!canReadItems(viewer)) return <p className={browserStyles.status}>Choose a campaign to browse spells.</p>;
  const mutationScope: SpellMutationScope = {
    viewer,
    isCurrent: () => mounted.current,
    isCampaignCurrent: () => campaignRef.current === viewer.campaignId,
  };
  const visibilityNotice = (spell: Spell) => (visibility.error && visibility.variables?.id === spell.id
    && visibility.variables.scope.viewer.campaignId === viewer.campaignId
    ? <p className={browserStyles.statusError} role="alert">{visibility.error.message}</p>
    : undefined);
  const visibilityActions = (spell: Spell): ActionMenuItem[] => spell.gm
    ? campaignVisibilityActions({
      gm: spell.gm,
      campaignId: viewer.campaignId,
      change: change => visibility.mutate({ id: spell.id, change, scope: mutationScope }),
      onCampaigns: () => setOverlay({ kind: "campaigns", spell }),
    })
    : [];
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  const emptyCatalog = !spells || spells.length === 0;
  if (emptyCatalog && !editing && !keptSlot) {
    return (
      <div className={browserStyles.status}>
        <p>No spells have been imported yet.</p>
        <p className={browserStyles.hint}>
          Import them on the server with <code>npm run import:5etools:spells</code>.
        </p>
        {newSpellButton}
      </div>
    );
  }

  let detail: React.ReactNode;
  if (shownSlot) {
    detail = (
      <SpellEditor
        ref={editorRef}
        key={shownSlot.serial}
        record={shownSlot.record}
        state={shownSlot.state}
        onChange={state => updateDraft(shownSlot.serial, state)}
        saveProgress={shownSlot.save}
        onSaveProgress={progress => updateSave(shownSlot.serial, progress)}
        buffer={shownSlot.buffer}
        mutationScope={mutationScope}
        placement={shownSlot.placement}
        derivedFromId={shownSlot.edit.target === "new" ? shownSlot.edit.from ?? undefined : undefined}
        actions={shownSlot.record.id > 0 && <EditingActions record={shownSlot.record} visibilityActions={visibilityActions} />}
        notice={shownSlot.record.id > 0 ? visibilityNotice(shownSlot.record) : (
          <PlacementFields
            noun="spell"
            campaigns={campaignList}
            currentId={viewer.campaignId}
            placement={shownSlot.placement}
            onChange={placement => updatePlacement(shownSlot.serial, placement)}
            disabled={shownSlot.save.pending}
          />
        )}
        onCancel={() => {
          setSlot(null);
          onEditEnd();
        }}
        onSaved={(saved, renamed) => finishSave(shownSlot.serial, saved, renamed)}
      />
    );
  } else if (editing && keptSlot) {
    // Another spell's changes are kept aside; edit mode here starts once they are resumed or discarded.
    detail = (
      <>
        <p className={browserStyles.status}>{parkedSlot
          ? `Return to ${parkedSlot.campaignName} to continue this draft, or discard it.`
          : `Save or discard the unsaved changes to ${slotName(keptSlot)} before ${showingNew ? "starting another spell" : "editing this one"}.`}
        </p>
        {!showingNew && <SpellDetail summary={selectedSummary} selectedId={selectedId} onSelect={onSelect} />}
      </>
    );
  } else if (showingNew) {
    detail = fromError
      ? <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{fromError.message}</p>
      : <p className={browserStyles.status}>Preparing a new spell…</p>;
  } else {
    detail = (
      <SpellDetail
        summary={selectedSummary}
        selectedId={selectedId}
        onSelect={onSelect}
        isActive={isActive}
        actions={isGm ? {
          onEdit: spell => onEdit({ target: spell.id, from: null }),
          onDuplicate: spell => onEdit({ target: "new", from: spell.id }),
          onOverlay: (kind, spell) => setOverlay({ kind, spell }),
          visibilityActions,
          visibilityNotice,
        } : undefined}
      />
    );
  }

  return (
    <>
    <BrowserLayout
      // Closing the narrow reader leaves edit mode; a draft with changes stays in the unsaved bar.
      detailState={{
        ...detailState,
        close: () => {
          if (shownSlot && editorRef.current?.settle() === false) return;
          if (editing) onEditEnd(showingNew ? null : undefined);
          detailState.close();
        },
      }}
      toolbar={emptyCatalog ? undefined : (
        <SpellFilters
          filters={filters}
          onChange={setFilters}
          sort={sort}
          onSortChange={setSort}
          options={filterOptions}
          resultCount={visibleSpells.length}
          total={spells.length}
          actions={newSpellButton}
        />
      )}
      list={
        <>
          {keptSlot && (
            <UnsavedBar
              name={parkedSlot ? `${slotName(keptSlot)} (${parkedSlot.campaignName})` : slotName(keptSlot)}
              onResume={parkedSlot ? undefined : () => onEdit(keptSlot.edit)}
              onDiscard={() => {
                setSlot(null);
                if (parkedSlot && editing && sameEdit(keptSlot.edit, editing)) onEditEnd();
              }}
              discardDisabled={keptSlot.save.pending}
            />
          )}
          {emptyCatalog ? (
            <p className={browserStyles.status}>No spells have been imported yet.</p>
          ) : visibleSpells.length === 0 ? (
            <p className={browserStyles.status}>No spells match.</p>
          ) : (
            <SpellList
              spells={visibleSpells}
              selectedId={selectedId}
              onSelect={(id, via) => {
                if (shownSlot && editorRef.current?.settle() === false) return;
                onSelect(id);
                detailState.onRowSelected(id, via);
              }}
              onActivate={detailState.open}
            />
          )}
        </>
      }
      detail={<>
        <RenameNotice repaired={repaired} onDismiss={() => setRepaired(null)} />
        {detail}
      </>}
      detailLabel="Spell details"
      dialogTitle={shownSlot && showingNew ? "New spell" : selectedSummary?.name ?? "Spell"}
      // A dialog takes over the narrow reader's dialog until it closes.
      hasSelection={(selectedSummary !== undefined || showingNew) && overlay === null}
    />
    {(overlay?.kind === "reset" || overlay?.kind === "delete") && (
      <SpellProvenanceDialogs
        overlay={overlay.kind}
        spell={overlay.spell}
        mutationScope={mutationScope}
        onClose={() => setOverlay(null)}
        onReset={({ spell, renamed }) => setRepaired(repairedBy(spell.name, renamed))}
        onDeleted={() => {
          if (!mounted.current || selectionRef.current !== selectionScope) return;
          detailState.close();
          onSelect(null);
        }}
      />
    )}
    {overlay?.kind === "classList" && <AddToClassListDialog spell={overlay.spell} scope={mutationScope} onClose={() => setOverlay(null)} />}
    {overlay?.kind === "creature" && <AddToCreatureDialog spell={overlay.spell} scope={mutationScope} onClose={() => setOverlay(null)} />}
    {overlay?.kind === "campaigns" && (
      <SpellCampaignsDialog
        spell={overlay.spell}
        mutationScope={mutationScope}
        onClose={() => setOverlay(null)}
        onRemoved={() => {
          setOverlay(null);
          if (shownSlot) setSlot(null);
          if (editing) onEditEnd(null);
          detailState.close();
          onSelect(null);
        }}
      />
    )}
    </>
  );
};

/** The stored spell's actions beside the editor's toolbar: they act at once and are not part of the draft. */
const EditingActions: React.FC<{ record: Spell; visibilityActions: (spell: Spell) => ActionMenuItem[] }> = ({ record, visibilityActions }) => {
  const { data: live } = useSpell(record.id);
  const spell = live ?? record;
  const items = visibilityActions(spell);
  return items.length > 0 ? <ActionMenu label={`Actions for ${spell.name}`} items={items} /> : null;
};

/** A campaign taken off no longer has the spell; when that is the current campaign, the spell leaves this view. */
const SpellCampaignsDialog: React.FC<{ spell: Spell; mutationScope: SpellMutationScope; onClose: () => void; onRemoved: () => void }> = ({
  spell,
  mutationScope,
  onClose,
  onRemoved,
}) => {
  const setCampaigns = useSetSpellCampaigns();
  return (
    <CampaignsDialog
      name={spell.name}
      initial={spell.gm?.campaignIds ?? null}
      pending={setCampaigns.isPending}
      error={setCampaigns.error}
      onClose={onClose}
      onSave={campaignIds => setCampaigns.mutate(
        { id: spell.id, campaignIds, scope: mutationScope },
        { onSuccess: saved => (saved ? onClose() : onRemoved()) },
      )}
    />
  );
};

/** "Reset to official" and Delete for one spell, wired to the spell hooks. */
const SpellProvenanceDialogs: React.FC<{
  overlay: "reset" | "delete";
  spell: Spell;
  mutationScope: SpellMutationScope;
  onClose: () => void;
  onReset: (answer: SpellWriteResult) => void;
  onDeleted: () => void;
}> = ({ overlay, spell, mutationScope, onClose, onReset, onDeleted }) => {
  const reset = useResetSpell();
  const remove = useDeleteSpell();
  // The creatures in any of the spell's campaigns that would lose their link to it.
  const affected = useSpellUsage(spell.id, { enabled: overlay === "delete", scope: "affected" });
  const creatures = affected.data?.entities.length ?? 0;
  const { viewer } = mutationScope;
  return (
    <ProvenanceDialogs
      overlay={overlay}
      onClose={onClose}
      onReset={answer => onReset(answer as SpellWriteResult)}
      onDeleted={onDeleted}
      adapter={{
        noun: "spell",
        name: spell.name,
        // The spell in the shape of its write body: the lists and tags it carries are not part of it.
        current: spell,
        optionalKeys: ["page", "castingTrigger", "rangeFeet", "material", "materialCostCp", "higherLevels", "attack"],
        officialKey: OFFICIAL_KEYS.spell(viewer, spell.id),
        loadOfficial: () => SpellApi.getOfficial(spell.id, viewer.campaignId),
        reset: () => reset.mutateAsync({ id: spell.id, scope: mutationScope }),
        remove: async () => {
          await remove.mutateAsync({ id: spell.id, scope: mutationScope, shared: reachesOtherCampaigns(spell.gm?.campaignIds) });
        },
        deleteWaiting: affected.isLoading,
        deleteNote: affected.isLoading ? <p role="status">Checking affected creatures…</p>
          : affected.error ? <p className={browserStyles.statusError} role="alert">Could not check which creatures name this spell.</p>
            : creatures > 0 && <p>{creatures} {creatures === 1 ? "creature names" : "creatures name"} it. Their spell lists will show it as plain text.</p>,
      }}
    />
  );
};

type SpellOverlay = "campaigns" | "reset" | "delete" | "classList" | "creature";

type SpellDetailActions = {
  onEdit: (spell: Spell) => void;
  onDuplicate: (spell: Spell) => void;
  /** Opens the dialog for the spell. */
  onOverlay: (kind: SpellOverlay, spell: Spell) => void;
  visibilityActions: (spell: Spell) => ActionMenuItem[];
  visibilityNotice: (spell: Spell) => React.ReactNode;
};

type SpellDetailProps = {
  summary?: SpellSummary;
  selectedId: number | null;
  onSelect: (id: number) => void;
  /** Whether the tab is shown: "Used by" is read again on each return to it. */
  isActive?: boolean;
  /** GM only. */
  actions?: SpellDetailActions;
};

const SpellDetail: React.FC<SpellDetailProps> = ({ summary, selectedId, onSelect, isActive = true, actions }) => {
  const { data: spell, error } = useSpell(summary ? summary.id : null);
  const { resolve } = useSpellResolver();

  // Spells named in the text select that spell in the browser.
  const renderSpell: SpellTokenRenderer = (token, key) => {
    const target = resolve(token);
    const label = token.display ?? token.name;
    if (!target) return <React.Fragment key={key}>{label}</React.Fragment>;
    return (
      <button key={key} type="button" className={styles.spellLink} onClick={() => onSelect(target.id)}>
        {label}
      </button>
    );
  };

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select a spell to read it.</p>;
  if (!summary) return <p className={browserStyles.status}>That spell is not in the compendium.</p>;

  return (
    <SpellCard
      summary={summary}
      spell={spell ?? undefined}
      error={error?.message ?? (spell === null ? "That spell is not available." : undefined)}
      renderSpell={renderSpell}
      headingId={`spell-heading-${summary.id}`}
      headerAction={actions && spell ? <ActionMenu label={`Options for ${spell.name}`} items={spellMenu(spell, actions)} /> : undefined}
      notice={spell ? (
        <>
          <ProvenanceNote origin={spell.origin ?? "homebrew"} source={spell.source} formerly={spell.formerly} />
          {actions?.visibilityNotice(spell)}
        </>
      ) : undefined}
      footer={actions ? <SpellUsagePanel spellId={summary.id} isActive={isActive} /> : undefined}
    />
  );
};

const spellMenu = (spell: Spell, actions: SpellDetailActions): ActionMenuItem[] => {
  const shared = provenanceActions({
    origin: spell.origin ?? "homebrew",
    open: kind => { if (kind !== "duplicate") actions.onOverlay(kind, spell); },
    // A spell is copied through the editor, so its copy can be changed before it is saved.
    without: ["duplicate"],
  });
  return [
    { label: "Edit", icon: <MdEdit />, onSelect: () => actions.onEdit(spell) },
    { label: "Duplicate as homebrew", icon: <MdContentCopy />, onSelect: () => actions.onDuplicate(spell) },
    { label: "Add to class list…", icon: <MdPlaylistAdd />, onSelect: () => actions.onOverlay("classList", spell) },
    { label: "Add to creature…", icon: <MdPets />, onSelect: () => actions.onOverlay("creature", spell) },
    ...shared.reset,
    ...actions.visibilityActions(spell),
    ...shared.remove,
  ];
};

const SpellUsagePanel: React.FC<{ spellId: number; isActive: boolean }> = ({ spellId, isActive }) => {
  const { data, isLoading, error } = useSpellUsage(spellId, { enabled: isActive });
  return <UsagePanel usage={data} loading={isLoading} error={error?.message} />;
};
