import React, { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MdContentCopy, MdEdit, MdPets, MdPlaylistAdd } from "react-icons/md";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { Spell, SpellSummary, SpellWriteResult } from "shared/domain/dnd5e/spell.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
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
import type { SelectVia } from "../browser/BrowserList.js";
import { BrowserListStatus } from "../browser/BrowserListStatus.js";
import { RecordMenu } from "../browser/RowMenu.js";
import type { SpellTokenRenderer } from "../RichText/RichText.js";
import { CompendiumLink } from "../RichText/CompendiumLink.js";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { UnsavedBar } from "../sheetEditor/DraftSlot.js";
import { PlacementFields } from "../sheetEditor/PlacementFields.js";
import { useDraftSlot, type DraftSlot } from "../sheetEditor/useDraftSlot.js";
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
  onSelect: (id: number | null, via?: SelectVia) => void;
  /** The spell in edit mode, from the URL (?spell=<id>&edit=1, ?spell=new&from=<id>); GMs only. */
  editing: EditLocation | null;
  /** Open edit mode as a new history entry. */
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode, selecting the saved spell, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
};

/**
 * The one draft the browser keeps (see `useDraftSlot`): it also survives the tab being hidden. A
 * new account remounts the browser (`CampaignSelectionProvider` is keyed by user id), but the same
 * account can gain or lose GM rights while it stays mounted, so the slot names its owner by both.
 */
type SpellDraftSlot = DraftSlot<SpellDraftState, SpellSaveProgress> & {
  /** The stored spell under the draft, or a homebrew shell (id 0) for a new one. */
  record: Spell;
};

const slotName = (slot: SpellDraftSlot) => slot.state.draft.name.trim() || (slot.edit.target === "new" ? "a new spell" : slot.record.name);

export const SpellBrowser: React.FC<SpellBrowserProps> = ({ isActive, selectedId, onSelect, editing: requested, onEdit, onEditEnd }) => {
  // Load the index the first time the page is shown, then keep it.
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);

  const { data: spells, isLoading, error, refetch } = useSpellIndex({ enabled: hasBeenActive });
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
  const { data: editSpell } = useSpell(editing && editing.target !== "new" ? editing.target : null);
  const { data: fromSpell, error: fromError } = useSpell(showingNew ? editing.from : null);
  const slots = useDraftSlot<SpellDraftSlot>({
    editing,
    campaignId,
    campaignName: campaign?.name ?? "the shared library",
    owner,
    onEditEnd,
    create: (edit, base) => {
      if (!viewer) return null;
      const record = edit.target === "new" ? (edit.from === null || fromSpell ? newSpellShell() : null) : editSpell ?? null;
      return record && {
        ...base,
        record,
        state: createSpellDraftState(edit.target === "new"
          ? (fromSpell ? spellToDraft(fromSpell, { duplicate: true }) : blankSpellDraft())
          : spellToDraft(record)),
      };
    },
  });
  // The spell writes' scope (`mutationScope`) needs these; the slot's own copies stay private to `useDraftSlot`.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const campaignRef = useRef(campaignId);
  useLayoutEffect(() => { campaignRef.current = campaignId; }, [campaignId]);
  const { updateDraft, updateSave, updatePlacement } = slots;
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const finishSave = (serial: number, saved: Spell, renamed?: RenameResult) =>
    slots.finishSave(serial, saved.id, () => setRepaired(repairedBy(saved.name, renamed)));

  const shownSlot = slots.shown;
  const keptSlot = slots.kept;
  const parkedSlot = slots.parked;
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
  // Without a list (loading, or a failed first read) the open spell is read by its ID; it names the narrow reader.
  const listed = spells !== undefined;
  const { data: openSpell } = useSpell(!listed && !showingNew ? selectedId : null);
  // A selection the filters hide (after a save, or from a link) stays open beside the list.
  const hiddenSelection = selectedSummary && !visibleSpells.some(spell => spell.id === selectedSummary.id)
    ? { name: selectedSummary.name, onShow: () => setFilters(EMPTY_SPELL_FILTERS) }
    : undefined;

  const newSpellButton = isGm && (
    <CreateButton onClick={() => onEdit({ target: "new", from: null })} title="New spell (n)" aria-keyshortcuts="n">
      New spell
    </CreateButton>
  );

  useKeyboardShortcuts({
    id: "compendium-spells-actions",
    title: "Compendium",
    priority: 11,
    enabled: isActive && isGm && !editing,
    shortcuts: [
      {
        id: "compendium-new-spell",
        bindings: [{ key: "n" }],
        label: "New spell",
        section: "view",
        action: () => {
          onEdit({ target: "new", from: null });
        },
      },
      ...(selectedId !== null
        ? [
            {
              id: "compendium-edit-spell",
              bindings: [{ key: "e" }],
              label: "Edit selected spell",
              section: "view" as const,
              action: () => {
                onEdit({ target: selectedId, from: null });
              },
            },
          ]
        : []),
    ],
  });

  // Loading, a failed read and an empty catalog show in the place of the rows, under the toolbar.
  const loading = isLoading || !hasBeenActive;
  if (!viewer || (loading && !canReadItems(viewer))) return <BrowserListStatus plural="spells" loading />;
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
  const failed = !loading && error ? { message: error.message, onRetry: () => void refetch() } : undefined;
  const hasRows = !loading && !failed;
  const emptyCatalog = hasRows && (!spells || spells.length === 0);
  // With no draft about, the empty catalog's own box carries New spell (as Items does), not the toolbar.
  const emptyOffersCreate = emptyCatalog && !editing && !keptSlot;
  // The record and its editor show whatever the list read does (as Items); not while the empty catalog offers the first record.
  const showsRecord = !emptyOffersCreate;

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
        onCancel={() => slots.endEdit()}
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
        {!showingNew && <SpellDetail summary={selectedSummary} listed={listed} selectedId={selectedId} />}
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
        listed={listed}
        selectedId={selectedId}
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
      toolbar={
        <SpellFilters
          filters={filters}
          onChange={setFilters}
          sort={sort}
          onSortChange={setSort}
          options={filterOptions}
          resultCount={visibleSpells.length}
          total={hasRows ? spells?.length ?? 0 : undefined}
          actions={!emptyOffersCreate && newSpellButton}
        />
      }
      list={
        <>
          {keptSlot && (
            <UnsavedBar
              name={parkedSlot ? `${slotName(keptSlot)} (${parkedSlot.campaignName})` : slotName(keptSlot)}
              onResume={parkedSlot ? undefined : () => onEdit(keptSlot.edit)}
              onDiscard={slots.discard}
              discardDisabled={keptSlot.save.pending}
            />
          )}
          <BrowserListStatus
            plural="spells"
            hidden={hasRows ? hiddenSelection : undefined}
            failed={failed}
            loading={loading}
            empty={emptyOffersCreate ? {
              text: "No spells have been imported yet.",
              hint: isGm && <>Import them on the server with <code>npm run import:5etools:spells</code>.</>,
              action: newSpellButton,
            } : emptyCatalog ? { text: "No spells have been imported yet." } : undefined}
            noMatch={hasRows && !emptyCatalog && visibleSpells.length === 0}
          />
          {hasRows && visibleSpells.length > 0 && (
            <SpellList
              spells={visibleSpells}
              selectedId={selectedId}
              onSelect={(id, via) => {
                if (shownSlot && editorRef.current?.settle() === false) return;
                onSelect(id, via);
                detailState.onRowSelected(id, via);
              }}
              onActivate={detailState.open}
            />
          )}
        </>
      }
      detail={showsRecord && <>
        <RenameNotice repaired={repaired} onDismiss={() => setRepaired(null)} />
        {detail}
      </>}
      detailLabel="Spell details"
      rowMenus={isGm}
      dialogTitle={shownSlot && showingNew ? "New spell" : selectedSummary?.name ?? openSpell?.name ?? "Spell"}
      // A dialog takes over the narrow reader's dialog until it closes.
      hasSelection={showsRecord && (selectedSummary !== undefined || (!listed && selectedId !== null) || showingNew) && overlay === null}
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
          if (shownSlot) slots.drop();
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
  return items.length > 0 ? <RecordMenu recordId={spell.id} label={`Actions for ${spell.name}`} items={items} /> : null;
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
  /** The list's entry for the selection. */
  summary?: SpellSummary;
  /** Whether the list has been read: without it the spell is read by its ID, with it a spell it lacks is not shown. */
  listed: boolean;
  selectedId: number | null;
  /** Whether the tab is shown: "Used by" is read again on each return to it. */
  isActive?: boolean;
  /** GM only. */
  actions?: SpellDetailActions;
};

const SpellDetail: React.FC<SpellDetailProps> = ({ summary, listed, selectedId, isActive = true, actions }) => {
  const { data: spell, error } = useSpell(summary ? summary.id : listed ? null : selectedId);
  const { resolve } = useSpellResolver();

  // Spells named in the text link to that spell.
  const renderSpell: SpellTokenRenderer = (token, key) => {
    const target = resolve(token);
    const label = token.display ?? token.name;
    if (!target) return <React.Fragment key={key}>{label}</React.Fragment>;
    return (
      <CompendiumLink key={key} section="spells" id={target.id} className={styles.spellLink}>
        {label}
      </CompendiumLink>
    );
  };

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select a spell to read it.</p>;
  if (listed && !summary) return <p className={browserStyles.status}>That spell is not in the compendium.</p>;
  // Until the list arrives the spell's own read stands in for its entry; its visibility comes with it.
  const entry = summary ?? (spell ? { ...spell, gm: undefined } : undefined);
  if (!entry) {
    if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
    return <p className={browserStyles.status}>{spell === null ? "That spell is not available." : "Loading spell…"}</p>;
  }

  return (
    <SpellCard
      summary={entry}
      spell={spell ?? undefined}
      error={error?.message ?? (spell === null ? "That spell is not available." : undefined)}
      renderSpell={renderSpell}
      headingId={`spell-heading-${entry.id}`}
      headerAction={actions && spell ? <RecordMenu recordId={spell.id} label={`Options for ${spell.name}`} items={spellMenu(spell, actions)} /> : undefined}
      notice={spell ? actions?.visibilityNotice(spell) : undefined}
      provenance={spell ? <ProvenanceNote origin={spell.origin ?? "homebrew"} source={spell.source} formerly={spell.formerly} /> : undefined}
      footer={actions ? <SpellUsagePanel spellId={entry.id} isActive={isActive} /> : undefined}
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
