import { CatalogEditor } from "./art/CatalogEditor.js";
import React, { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import {
  useCreateDnD5eEntity,
  useDeleteDnD5eEntity,
  useDnD5eEntity,
  useDnD5eEntitySummaries,
  useResetDnD5eEntity,
  useSetEntityCampaigns,
  useSetEntityVisibility,
} from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { MdContentCopy, MdEdit } from "react-icons/md";
import DnD5eEntityApi, { type EntityWriteResult } from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { OFFICIAL_KEYS } from "../../api/query/keys.js";
import { originOf } from "../provenance/OriginBadge.js";
import { ProvenanceNote } from "../provenance/ProvenanceNote.js";
import { RenameNotice, repairedBy, type Repaired } from "../provenance/RenameNotice.js";
import { ProvenanceDialogs, provenanceActions, type ProvenanceOverlay } from "../provenance/provenanceActions.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { PlacementFields } from "../sheetEditor/PlacementFields.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import type { SelectVia } from "../browser/BrowserList.js";
import { BrowserListStatus } from "../browser/BrowserListStatus.js";
import { RecordMenu } from "../browser/RowMenu.js";
import { itemScopeLine } from "../items/itemFormat.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { EntityFilters } from "./EntityFilters.js";
import { EntityList } from "./EntityList.js";
import { EntitySheet } from "./EntitySheet.js";
import { DetailsDraftContext, useDetailsDraft } from "../pcSheet/host/PcBuildEditor.js";
import { useReportKeptDraft } from "../pcSheet/host/keptDraft.js";
import { PcSheetHost, type PcSheetBrowserNavigation, type PcSheetNavigation } from "../pcSheet/host/PcSheetHost.js";
import {
  EntityEditor,
  type EntityEditorHandle,
  type EntitySaveProgress,
} from "./editor/EntityEditor.js";
import { UnsavedBar } from "../sheetEditor/DraftSlot.js";
import { useDraftSlot, type DraftSlot } from "../sheetEditor/useDraftSlot.js";
import { createEntityDraftState, type EntityDraftState } from "./editor/hooks/useEntityDraft.js";
import { PlayerCharacterForm } from "./PlayerCharacterForm.js";
import { openOnClassPicker } from "../pcSheet/build/LevelStop.js";
import { DEFAULT_PLAYER_CHARACTER, playerCharacterTemplate, type PlayerCharacterInput } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { defaultPlacement } from "shared/domain/compendiumScope.js";
import { NewEntityDraftContext } from "./editor/model/options.js";
import { createDefaultEntity, duplicateEntity, type EntityDraft } from "./editor/model/defaults.js";
import { InventorySection } from "./InventorySection.js";
import type { ItemMutationScope } from "../../api/query/itemCache.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import type { EditLocation, LeaveGuard } from "../../hooks/useCompendiumUrl.js";
import { useMountedViewerScope } from "../../hooks/useMountedViewerScope.js";
import { hasInventory } from "shared/domain/encounters/dnd5e/inventory.js";
import {
  EMPTY_ENTITY_FILTERS,
  collectEntityFilterOptions,
  filterEntities,
  sortEntities,
  type EntityFilterState,
  type EntitySort,
} from "./entityFilters.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Entities.module.css";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";

type EntityBrowserProps = {
  /** The signed-in GM; viewer-scoped caches such as inventories are keyed by them. */
  viewer: ItemViewer;
  sheetNavigation: PcSheetBrowserNavigation;
  /** The campaign selected in the shell; its party's PCs carry a Party badge. */
  partyCampaignId: number | null;
  /** The page and tab stay mounted while hidden; load the index the first time this is shown. */
  isActive: boolean;
  /** The Compendium owns the selection and its URL (?entity=<id>). */
  selectedId: number | null;
  onSelect: (id: number | null, via?: SelectVia) => void;
  /** The entity in edit mode, from the URL (?entity=<id>&edit=1, ?entity=new&from=<id>). */
  editing: EditLocation | null;
  /** Open edit mode as a new history entry. */
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode, selecting the saved template, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
};

/** The one draft the browser keeps; see `useDraftSlot`. */
type EntityDraftSlot = DraftSlot<EntityDraftState, EntitySaveProgress> & {
  /** What the sheet renders under the draft: the template as loaded, or a homebrew shell. */
  entity: DnD5eEntityDetails;
  /**
   * The template a "Duplicate" draft was copied from; its save records it as the original. A player
   * character has no duplicate on the server, so its copy saves as a plain new template.
   */
  derivedFromId?: number;
};

/** A sheet for a draft that has no template yet. */
const newEntityShell = (draft: EntityDraft): DnD5eEntityDetails => ({
  ...createDefaultEntity(draft.role),
  templateId: 0,
  createdAt: "",
  source: "homebrew",
  imported: false,
  locallyEdited: false,
});

const draftName = (slot: EntityDraftSlot) => slot.state.draft.name.trim() || (slot.edit.target === "new" ? "a new entity" : slot.entity.name);

/** An entry of the previous campaign's list, without that campaign's visibility state. */
const withoutGm = (summary: DnD5eEntitySummary): DnD5eEntitySummary => ({ ...summary, gm: undefined });

/**
 * A template read on its own, as the list would show it while the list is missing. Its campaigns and
 * visibility come only with the list.
 */
const summaryOf = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId,
  name: entity.name,
  role: entity.role,
  hp: entity.hp,
  ...(entity.printedDetails?.hp ? { hpByRule: true } : {}),
  cr: entity.cr,
  creatureType: entity.creatureType,
  size: entity.size,
  featuredNpc: entity.role === "npc" && entity.settings?.compendium?.featured === true,
  source: entity.source,
  imported: entity.imported,
  locallyEdited: entity.locallyEdited,
});

/** Whether saving creates an entity: a new one or a duplicate of a player character. */
const createsEntity = (slot: EntityDraftSlot) => slot.edit.target === "new";

/**
 * The GM's catalog of reusable entity templates in the selected campaign (see
 * shared/domain/compendiumScope.ts). Summaries feed the list and carry each entity's campaigns and
 * visibility there; the selected template loads in full through the Encounter Manager's template
 * loader and shares its cache. Create, edit and duplicate open an edit mode on the sheet; see
 * `EntityEditor`. A draft belongs to the campaign it was started in.
 */
export const EntityBrowser: React.FC<EntityBrowserProps> = ({ viewer, sheetNavigation, partyCampaignId, isActive, selectedId, onSelect, editing, onEdit, onEditEnd }) => {
  const scope = useMountedViewerScope(viewer);
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);
  const { data: party } = useCampaignParty(partyCampaignId, { enabled: hasBeenActive });
  const partyIds = useMemo(() => new Set(party?.map(member => member.entityId)), [party]);

  const campaignId = viewer.campaignId;
  const [setupId, setSetupId] = useState<number>();
  const [building, setBuilding] = useState<string>();
  // The GM's name-first form for a new player character, shown in the reader (design §1, J1).
  const [creatingCharacter, setCreatingCharacter] = useState<string>();
  const characterFormOpen = creatingCharacter === `${campaignId}`;
  const createCharacter = useCreateDnD5eEntity();
  const buildOpen = building === `${campaignId}:${selectedId}`;
  const details = useDetailsDraft(buildOpen ? `${viewer.userId}:${campaignId}:${selectedId}` : undefined);
  const closeBuild = useCallback(() => setBuilding(undefined), []);
  useReportKeptDraft(details.unsaved, closeBuild, sheetNavigation.onDraftKept);
  const mayLeaveBuild = sheetNavigation.mayLeave;
  const campaign = useSelectedCampaign();
  const campaignList = useCampaignList();
  const campaignName = (id: number) => campaignList.find(item => item.id === id)?.name ?? `campaign ${id}`;
  // After a campaign switch the previous list stands in until the new one loads, so an open sheet
  // (and an inventory being edited) stays mounted. Authoring waits for the new campaign's list.
  const { data: answered, isLoading, isPlaceholderData: switching, error, refetch } =
    useDnD5eEntitySummaries(campaignId, { enabled: hasBeenActive, keepPrevious: true });
  const entities = useMemo(() => switching ? answered?.map(withoutGm) : answered, [answered, switching]);
  const [filters, setFilters] = useState<EntityFilterState>(EMPTY_ENTITY_FILTERS);
  const [sort, setSort] = useState<EntitySort>("name");
  const showingNew = editing?.target === "new";

  // The draft slot. It is created from the URL's edit location once its template has loaded, and
  // kept while it is worth keeping; otherwise it is dropped when edit mode ends.
  const known = (id: number | null) => !switching && id !== null && (answered?.some(entity => entity.templateId === id) ?? false);
  const editTarget = editing && editing.target !== "new" && known(editing.target) ? editing.target : 0;
  const duplicateFrom = showingNew && known(editing.from) ? editing.from ?? 0 : 0;
  const { data: editEntity } = useDnD5eEntity(editTarget);
  const { data: fromEntity, error: fromError } = useDnD5eEntity(duplicateFrom);
  const slots = useDraftSlot<EntityDraftSlot>({
    editing,
    campaignId,
    campaignName: campaign?.name ?? "the shared library",
    onEditEnd,
    create: (edit, base) => {
      if (edit.target !== "new") {
        return editEntity ? { ...base, entity: editEntity, state: createEntityDraftState({ target: edit.target, entity: editEntity }) } : null;
      }
      if (edit.from !== null && !fromEntity) return null;
      const draft = fromEntity ? duplicateEntity(fromEntity) : createDefaultEntity();
      return {
        ...base,
        ...(fromEntity && fromEntity.role !== "pc" ? { derivedFromId: fromEntity.templateId } : {}),
        entity: newEntityShell(draft),
        state: createEntityDraftState({ target: "new", entity: draft }),
      };
    },
  });
  const { shown: slot, kept: keptSlot, parked: parkedSlot, updateDraft, updateSave, updatePlacement } = slots;
  const slotShown = slot !== null;
  // The draft the unsaved bar offers to resume, and the last Resume's leave. Once that draft is
  // discarded, saved, parked or replaced, a question still waiting asks about nothing: withdraw it.
  const resumable = keptSlot && !parkedSlot ? keptSlot.serial : null;
  const resumeLeave = useRef<{ serial: number; withdraw: ReturnType<LeaveGuard> } | null>(null);
  useLayoutEffect(() => {
    const asked = resumeLeave.current;
    if (!asked || asked.serial === resumable) return;
    resumeLeave.current = null;
    asked.withdraw?.();
  }, [resumable]);
  // On narrow screens the editor is always in the open reader, also after Forward to the selected
  // row's edit URL or a resize from the desktop layout. Closing the reader ends edit mode first.
  const detailState = useBrowserDetail({
    selectedId: showingNew ? `new:${editing.from ?? ""}` : characterFormOpen ? "new-character" : selectedId,
    keepOpen: slotShown || buildOpen || characterFormOpen,
  });
  const editorRef = useRef<EntityEditorHandle>(null);
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const finishSave = (serial: number, saved: DnD5eEntityDetails, renamed?: RenameResult) =>
    slots.finishSave(serial, saved.templateId, (origin, selects) => {
      setRepaired(repairedBy(saved.name, renamed));
      // A created character is marked for build setup only when the save selects it.
      if (selects && createsEntity(origin) && saved.role === "pc") setSetupId(saved.templateId);
    });

  // The campaigns dialog belongs to the selection it was opened for.
  const [overlay, setOverlay] = useState<{ kind: "campaigns" | ProvenanceOverlay; summary: DnD5eEntitySummary } | null>(null);
  const selectionScope = `${campaignId}:${selectedId}`;
  const [seenSelection, setSeenSelection] = useState(selectionScope);
  if (selectionScope !== seenSelection) {
    setSeenSelection(selectionScope);
    setOverlay(null);
  }
  const visibility = useSetEntityVisibility();
  const visibilityActions = (summary: DnD5eEntitySummary): ActionMenuItem[] => summary.gm
    ? campaignVisibilityActions({
      gm: summary.gm,
      campaignId,
      change: change => visibility.mutate({ id: summary.templateId, change, viewer: scope.viewer }),
      onCampaigns: () => setOverlay({ kind: "campaigns", summary }),
    })
    : [];
  const visibilityNotice = (id: number) => (visibility.error && visibility.variables?.id === id
    && visibility.variables.viewer.campaignId === campaignId
    ? <p className={browserStyles.statusError} role="alert">{visibility.error.message}</p>
    : undefined);

  const deferredFilters = useDeferredValue(filters);
  const visibleEntities = useMemo(
    () => switching ? [] : sortEntities(filterEntities(entities ?? [], deferredFilters), sort),
    [entities, switching, deferredFilters, sort]
  );
  const filterOptions = useMemo(() => collectEntityFilterOptions(entities ?? []), [entities]);
  const selectedSummary = entities?.find(entity => entity.templateId === selectedId);
  // Without a list (loading, or a failed first read) the open template is read by its ID; it names the narrow reader.
  const hasList = entities !== undefined;
  const { data: openEntity } = useDnD5eEntity(!hasList && !showingNew ? selectedId ?? 0 : 0);
  // A selection the filters hide (after a save, or from a link) stays open beside the list.
  const hiddenSelection = !switching && selectedSummary && !visibleEntities.some(entity => entity.templateId === selectedSummary.templateId)
    ? selectedSummary
    : undefined;

  const newEntityButton = (
    <CreateButton
      title="New entity (n)"
      aria-keyshortcuts="n"
      onClick={() => mayLeaveBuild(() => {
        setBuilding(undefined);
        setCreatingCharacter(undefined);
        onEdit({ target: "new", from: null });
      })}
    >
      New entity
    </CreateButton>
  );

  const canEditSelectedEntity = Boolean(selectedSummary) && !(selectedSummary?.role === "pc" && campaignId !== null);
  useKeyboardShortcuts({
    id: "compendium-entities-actions",
    title: "Compendium",
    priority: 11,
    enabled: isActive && !editing && !building && !creatingCharacter,
    shortcuts: [
      {
        id: "compendium-new-entity",
        bindings: [{ key: "n" }],
        label: "New entity",
        section: "view",
        action: () => {
          mayLeaveBuild(() => {
            setBuilding(undefined);
            setCreatingCharacter(undefined);
            onEdit({ target: "new", from: null });
          });
        },
      },
      ...(canEditSelectedEntity && selectedId !== null
        ? [
            {
              id: "compendium-edit-entity",
              bindings: [{ key: "e" }],
              label: "Edit selected entity",
              section: "view" as const,
              action: () => {
                onEdit({ target: selectedId, from: null });
              },
            },
          ]
        : []),
    ],
  });
  // A character lives in a campaign's party; the form is not offered over a draft or in the shared library.
  const newCharacterButton = campaignId !== null && !editing && !keptSlot && (
    <CreateButton onClick={() => mayLeaveBuild(() => {
      setBuilding(undefined);
      createCharacter.reset();
      setCreatingCharacter(`${campaignId}`);
    })}>
      New character
    </CreateButton>
  );
  // The GM's route, not /mine: the template stays listed and browsable, and no one is its controller yet.
  const submitCharacter = (input: PlayerCharacterInput) => {
    createCharacter.mutate({
      entity: { ...createDefaultEntity("pc"), ...playerCharacterTemplate(input) },
      placement: defaultPlacement(campaignId),
      viewer: scope.viewer,
    }, {
      onSuccess: ({ entity }) => {
        openOnClassPicker(entity.templateId);
        setCreatingCharacter(undefined);
        onSelect(entity.templateId);
        detailState.onRowSelected(entity.templateId, "keyboard");
        setSetupId(undefined);
        setBuilding(`${campaignId}:${entity.templateId}`);
      },
    });
  };
  const unsavedBar = keptSlot && (
    <UnsavedBar
      name={parkedSlot ? `${draftName(keptSlot)} (${parkedSlot.campaignName})` : draftName(keptSlot)}
      onResume={parkedSlot ? undefined : () => {
        const withdraw = mayLeaveBuild(() => {
          setBuilding(undefined);
          onEdit(keptSlot.edit);
        });
        resumeLeave.current = { serial: keptSlot.serial, withdraw };
      }}
      onDiscard={slots.discard}
    />
  );
  // A PC's sheet and its Build view both fill the reader edge to edge; each draws its own padding.
  const flushDetail = !slotShown && !(editing && slots.slot) && !showingNew
    && (selectedSummary ?? openEntity)?.role === "pc" && scope.viewer.campaignId !== null;
  const flushSheet = flushDetail && !detailState.isNarrow;

  const detailProps = {
    selectedId, listed: hasList, scope, onEdit, partyIds, visibilityActions, visibilityNotice, campaignName,
    onProvenance: (kind: ProvenanceOverlay, summary: DnD5eEntitySummary) => setOverlay({ kind, summary }),
    canAuthor: !switching, isActive, sheetNavigation,
    onBuildOpen: selectedId === null ? undefined : () => {
      setSetupId(undefined);
      setBuilding(`${campaignId}:${selectedId}`);
    },
    onBuildSetup: setupId !== undefined && setupId === selectedId,
    onBuildClose: buildOpen ? () => setBuilding(undefined) : undefined,
    flush: flushSheet,
  };

  let detail: React.ReactNode;
  if (characterFormOpen && !slotShown) {
    detail = (
      <PlayerCharacterForm
        key="new-character"
        focusName
        defaults={DEFAULT_PLAYER_CHARACTER}
        title="New character"
        intro="Give it a name; Build opens right after, to choose a class, origin and scores."
        submitLabel="Create character"
        pending={createCharacter.isPending}
        error={createCharacter.error}
        onSubmit={submitCharacter}
        onCancel={() => setCreatingCharacter(undefined)}
      />
    );
  } else if (slotShown) {
    const target = slot.edit.target;
    const inventory = target !== "new" && hasInventory(slot.entity)
      && <InventorySection entityId={target} scope={scope} canEdit />;
    const stored = target === "new" ? undefined : entities?.find(entity => entity.templateId === target);
    const storedActions = stored && !createsEntity(slot) ? visibilityActions(stored) : [];
    detail = (
      <NewEntityDraftContext value={createsEntity(slot)}>
      <EntityEditor
        ref={editorRef}
        key={slot.serial}
        entity={slot.entity}
        state={slot.state}
        onChange={state => updateDraft(slot.serial, state)}
        saveProgress={slot.save}
        onSaveProgress={progress => updateSave(slot.serial, progress)}
        buffer={slot.buffer}
        viewer={scope.viewer}
        placement={slot.placement}
        derivedFromId={slot.derivedFromId}
        notice={createsEntity(slot) ? (
          <PlacementFields
            noun="entity"
            campaigns={campaignList}
            currentId={campaignId}
            placement={slot.placement}
            onChange={placement => updatePlacement(slot.serial, placement)}
            disabled={slot.save.pending}
          />
        ) : visibilityNotice(target as number)}
        actions={storedActions.length > 0 && <RecordMenu recordId={slot.entity.templateId} label={`Actions for ${slot.entity.name}`} items={storedActions} />}
        onCancel={() => slots.endEdit()}
        onSaved={(saved, renamed) => finishSave(slot.serial, saved, renamed)}
      >
        {inventory}
      </EntityEditor>
      </NewEntityDraftContext>
    );
  } else if (editing && slots.slot) {
    // Another entity's changes, or a draft from another campaign, are kept aside; edit mode here
    // starts once they are resumed or discarded.
    detail = (
      <>
        <p className={browserStyles.status}>{parkedSlot
          ? `Return to ${parkedSlot.campaignName} to continue this draft, or discard it.`
          : `Save or discard the unsaved changes to ${draftName(slots.slot)} before ${editing.target === "new" ? "starting another entity" : "editing this one"}.`}
        </p>
        {editing.target !== "new" && <EntityDetail summary={selectedSummary} {...detailProps} />}
      </>
    );
  } else if (showingNew) {
    detail = fromError
      ? <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{fromError.message}</p>
      : editing.from !== null && !switching && answered && !known(editing.from)
        ? <p className={browserStyles.status}>That entity is not in the compendium.</p>
        : <p className={browserStyles.status}>Preparing a new entity…</p>;
  } else {
    detail = <EntityDetail summary={selectedSummary} {...detailProps} />;
  }

  // Loading, a failed read and an empty catalog show in the place of the rows, under the toolbar.
  const loading = isLoading || !hasBeenActive;
  const failed = !loading && error ? { message: error.message, onRetry: () => void refetch() } : undefined;
  const hasRows = !loading && !failed;
  const catalog = entities ?? [];
  // With no draft about, the empty catalog's own box carries New entity (as Items does), not the toolbar.
  const emptyOffersCreate = hasRows && catalog.length === 0 && !editing && !keptSlot && !characterFormOpen;
  // The record and its editor show whatever the list read does (as Items); not while the empty catalog offers the first record.
  const showsRecord = !emptyOffersCreate;
  const listed = hasRows && !switching && !emptyOffersCreate;
  const content = (
    <BrowserLayout
      // Closing the narrow reader leaves edit mode; a draft with changes stays in the unsaved bar.
      detailState={{
        ...detailState,
        close: () => mayLeaveBuild(() => {
          if (slotShown && editorRef.current?.settle() === false) return;
          setBuilding(undefined);
          setCreatingCharacter(undefined);
          if (editing) onEditEnd(showingNew ? null : undefined);
          detailState.close();
        }),
      }}
      toolbar={
        <EntityFilters
          filters={filters}
          onChange={setFilters}
          sort={sort}
          onSortChange={setSort}
          options={filterOptions}
          resultCount={visibleEntities.length}
          total={hasRows ? catalog.length : undefined}
          actions={!emptyOffersCreate && <>{newCharacterButton}{newEntityButton}</>}
        />
      }
      list={
        <>
          {unsavedBar}
          <BrowserListStatus
            plural="entities"
            hidden={hasRows && hiddenSelection ? { name: hiddenSelection.name, onShow: () => setFilters(EMPTY_ENTITY_FILTERS) } : undefined}
            failed={failed}
            loading={loading || (hasRows && switching && !emptyOffersCreate)}
            empty={emptyOffersCreate
              ? { text: "No entities yet.", action: <>{newCharacterButton}{newEntityButton}</> }
              : listed && catalog.length === 0 ? { text: "No entities yet." } : undefined}
            noMatch={listed && catalog.length > 0 && visibleEntities.length === 0}
          />
          {listed && visibleEntities.length > 0 && (
            <EntityList
              entities={visibleEntities}
              label="Entities"
              partyIds={partyIds}
              selectedId={selectedId}
              onSelect={(id, via) => {
                const choose = () => {
                  if (slotShown && editorRef.current?.settle() === false) return;
                  if (id !== selectedId) setBuilding(undefined);
                  setCreatingCharacter(undefined);
                  onSelect(id, via);
                  detailState.onRowSelected(id, via);
                };
                if (id === selectedId) choose();
                else mayLeaveBuild(choose);
              }}
              onActivate={detailState.open}
            />
          )}
        </>
      }
      detail={showsRecord && <>
        <RenameNotice repaired={repaired} onDismiss={() => setRepaired(null)} />
        <DetailsDraftContext value={details}>{detail}</DetailsDraftContext>
      </>}
      detailLabel="Entity details"
      rowMenus
      dialogTitle={characterFormOpen ? "New character" : slot?.edit.target === "new" ? "New entity" : selectedSummary?.name ?? openEntity?.name ?? "Entity"}
      // Only while shown: following an inventory link to an item must not leave this dialog over Items.
      // The campaigns dialog takes over the narrow reader's dialog until it closes.
      hasSelection={isActive && showsRecord && (selectedSummary !== undefined || (!hasList && selectedId !== null) || showingNew || characterFormOpen) && overlay === null}
      flushDetail={flushDetail}
    />
  );

  return (
    <>
      {content}
      {overlay?.kind === "campaigns" && (
        <EntityCampaignsDialog
          summary={overlay.summary}
          scope={scope}
          onClose={() => setOverlay(null)}
          onRemoved={() => {
            setOverlay(null);
            if (slots.slot?.edit.target === overlay.summary.templateId) slots.drop();
            if (editing) onEditEnd(null);
            detailState.close();
            onSelect(null);
          }}
        />
      )}
      {overlay && overlay.kind !== "campaigns" && (
        <EntityProvenanceDialogs
          overlay={overlay.kind}
          summary={overlay.summary}
          scope={scope}
          onClose={() => setOverlay(null)}
          onReset={({ entity, renamed }) => setRepaired(repairedBy(entity.name, renamed))}
          onDeleted={() => {
            if (slots.slot?.edit.target === overlay.summary.templateId) slots.drop();
            if (editing) onEditEnd(null);
            detailState.close();
            onSelect(null);
          }}
        />
      )}
    </>
  );
};

/** Reset to official and Delete for one entity (a player character has neither), wired to the entity hooks. */
const EntityProvenanceDialogs: React.FC<{
  overlay: ProvenanceOverlay;
  summary: DnD5eEntitySummary;
  scope: ItemMutationScope;
  onClose: () => void;
  onReset: (answer: EntityWriteResult) => void;
  onDeleted: () => void;
}> = ({ overlay, summary, scope, onClose, onReset, onDeleted }) => {
  const { data: entity } = useDnD5eEntity(summary.templateId);
  const reset = useResetDnD5eEntity();
  const remove = useDeleteDnD5eEntity();
  const { viewer } = scope;
  return (
    <ProvenanceDialogs
      overlay={overlay}
      onClose={onClose}
      onReset={answer => onReset(answer as EntityWriteResult)}
      onDeleted={onDeleted}
      adapter={{
        noun: "entity",
        name: summary.name,
        current: entity ?? summary,
        optionalKeys: [
          "imageUrl", "creatureType", "typeTags", "cr", "hpFormula", "printedDetails", "speeds", "saves", "skills",
          "passivePerception", "languages", "legendaryHeader",
        ],
        officialKey: OFFICIAL_KEYS.entity(viewer, summary.templateId),
        loadOfficial: () => DnD5eEntityApi.getOfficial(summary.templateId, viewer.campaignId),
        reset: () => reset.mutateAsync({ id: summary.templateId, campaignId: viewer.campaignId }),
        remove: async () => {
          await remove.mutateAsync({ id: summary.templateId, campaignId: viewer.campaignId });
        },
        deleteNote: <>An entity in an encounter cannot be deleted; remove it from the encounter first.</>,
      }}
    />
  );
};

/** A campaign taken off no longer has the entity; when that is the current campaign, it leaves this view. */
const EntityCampaignsDialog: React.FC<{ summary: DnD5eEntitySummary; scope: ItemMutationScope; onClose: () => void; onRemoved: () => void }> = ({
  summary,
  scope,
  onClose,
  onRemoved,
}) => {
  const setCampaigns = useSetEntityCampaigns();
  return (
    <CampaignsDialog
      name={summary.name}
      initial={summary.gm?.campaignIds ?? null}
      pending={setCampaigns.isPending}
      error={setCampaigns.error}
      onClose={onClose}
      onSave={campaignIds => setCampaigns.mutate(
        { id: summary.templateId, campaignIds, viewer: scope.viewer },
        { onSuccess: ({ entity }) => (entity ? onClose() : onRemoved()) },
      )}
    />
  );
};

type EntityDetailProps = {
  /** The list's entry for the selection. */
  summary?: DnD5eEntitySummary;
  selectedId: number | null;
  /** Whether the list has been read: without it the template is read by its ID, with it a template it lacks is not shown. */
  listed: boolean;
  scope: ItemMutationScope;
  onEdit: (edit: EditLocation) => void;
  partyIds: ReadonlySet<number>;
  visibilityActions: (summary: DnD5eEntitySummary) => ActionMenuItem[];
  visibilityNotice: (id: number) => React.ReactNode;
  campaignName: (id: number) => string;
  /** Opens Reset to official or Delete for the entity. */
  onProvenance: (kind: ProvenanceOverlay, summary: DnD5eEntitySummary) => void;
  canAuthor: boolean;
  isActive: boolean;
  sheetNavigation: PcSheetNavigation;
  onBuildOpen?: () => void;
  onBuildSetup: boolean;
  onBuildClose?: () => void;
  flush?: boolean;
};

const EntityDetail: React.FC<EntityDetailProps> = ({
  summary: listedSummary, selectedId, listed, scope, onEdit, partyIds, visibilityActions, visibilityNotice, campaignName, onProvenance, canAuthor, isActive,
  sheetNavigation, onBuildOpen, onBuildSetup, onBuildClose, flush,
}) => {
  const [editingCatalog, setEditingCatalog] = useState<string>();
  const catalogId = selectedId + ":" + scope.viewer.campaignId;
  const trigger = useRef<HTMLButtonElement>(null);
  if (editingCatalog && (editingCatalog !== catalogId || !canAuthor || !isActive)) setEditingCatalog(undefined);
  // With the list, only a template in it is loaded; an unknown ID shows a message instead of a failed request.
  const { data: entity, error, isLoading } = useDnD5eEntity(listedSummary?.templateId ?? (listed ? 0 : selectedId ?? 0));

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select an entity to see its details.</p>;
  if (listed && !listedSummary) return <p className={browserStyles.status}>That entity is not in the compendium.</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  if (isLoading || !entity) return <p className={browserStyles.status}>Loading {listedSummary?.name ?? "entity"}…</p>;
  const summary = listedSummary ?? summaryOf(entity);
  const isPc = entity.role === "pc";
  // A player character is reset, copied and removed through its sheet and party, not here.
  const shared = provenanceActions({
    origin: originOf(summary),
    open: kind => onProvenance(kind, summary),
    without: isPc ? ["reset", "duplicate", "delete"] : ["duplicate"],
  });
  // Authoring waits for the list, as after a campaign switch: its edit mode starts from a listed template.
  const headerAction = canAuthor && listedSummary !== undefined && (
    <>
      {editingCatalog === catalogId && <CatalogEditor entity={entity} campaignId={scope.viewer.campaignId}
        trigger={trigger} close={() => setEditingCatalog(undefined)} />}
      <RecordMenu recordId={entity.templateId} triggerRef={trigger}
        label={`Actions for ${entity.name}`}
        items={[
          // A PC sheet edits its build. Without a campaign there is no PC sheet, so a PC keeps the stat-block editor.
          ...(isPc && scope.viewer.campaignId !== null
            ? (onBuildOpen ? [{ label: "Build", icon: <MdEdit />, onSelect: onBuildOpen }] : [])
            : [{ label: "Edit", icon: <MdEdit />, onSelect: () => onEdit({ target: entity.templateId, from: null }) }]),
          { label: "Icon and roles", onSelect: () => setEditingCatalog(catalogId) },
          { label: "Duplicate", icon: <MdContentCopy />, onSelect: () => onEdit({ target: "new", from: entity.templateId }) },
          ...shared.reset,
          ...visibilityActions(summary),
          ...shared.remove,
        ]}
      />
    </>
  );
  // The GM's campaigns and visibility line, worded as for items and spells.
  const scopeLine = summary.gm ? itemScopeLine({ ...summary.gm, hiddenByFamily: false }, campaignName) : null;
  const provenance = <ProvenanceNote origin={originOf(summary)} source={summary.source} />;
  const notice = (
    <>
      {isPc && provenance}
      {scopeLine && <p className={styles.visibility} role="status">{scopeLine}</p>}
      {visibilityNotice(summary.templateId)}
    </>
  );
  if (isPc && scope.viewer.campaignId !== null) {
    if (!isActive) return null;
    return (
      <PcSheetHost
        key={entity.templateId}
        scope={scope}
        entityId={entity.templateId}
        viewerRole="gm"
        eligible={canAuthor}
        onBuildOpen={onBuildOpen}
        onBuildClose={onBuildClose}
        onBuildSetup={onBuildSetup ? onBuildOpen : undefined}
        {...sheetNavigation}
        headerAction={headerAction}
        notice={notice}
        inParty={partyIds.has(entity.templateId)}
        flush={flush}
      />
    );
  }

  // Shown only while the template is eligible; stored items return when it is again.
  const inventory = hasInventory(entity) && <InventorySection entityId={entity.templateId} scope={scope} canEdit />;
  return (
    <EntitySheet entity={entity} headerAction={headerAction} inParty={partyIds.has(entity.templateId)} notice={notice} provenance={!isPc && provenance}>
      {inventory}
    </EntitySheet>
  );
};
