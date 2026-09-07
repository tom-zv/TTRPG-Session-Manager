import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import {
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
import { ActionMenu, type ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { PlacementFields } from "../sheetEditor/PlacementFields.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import { itemScopeLine } from "../items/itemFormat.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { EntityFilters } from "./EntityFilters.js";
import { EntityList } from "./EntityList.js";
import { EntitySheet } from "./EntitySheet.js";
import { PcSheetHost, type PcSheetNavigation } from "../pcSheet/host/PcSheetHost.js";
import {
  EntityEditor,
  type EntityEditorHandle,
  type EntitySaveProgress,
} from "./editor/EntityEditor.js";
import { UnsavedBar, isWorthKeeping, useUnloadWarning } from "../sheetEditor/DraftSlot.js";
import { createEditorBuffer, type EditorBuffer } from "../sheetEditor/SheetEditContext.js";
import { createEntityDraftState, type EntityDraftState } from "./editor/hooks/useEntityDraft.js";
import { createDefaultEntity, duplicateEntity, type EntityDraft } from "./editor/model/defaults.js";
import { InventorySection } from "./InventorySection.js";
import type { ItemMutationScope } from "../../api/query/itemCache.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import type { EditLocation } from "../../hooks/useCompendiumUrl.js";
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
  sheetNavigation: PcSheetNavigation;
  /** The campaign selected in the shell; its party's PCs carry a Party badge. */
  partyCampaignId: number | null;
  /** The page and tab stay mounted while hidden; load the index the first time this is shown. */
  isActive: boolean;
  /** The Compendium owns the selection and its URL (?entity=<id>). */
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** The entity in edit mode, from the URL (?entity=<id>&edit=1, ?entity=new&from=<id>). */
  editing: EditLocation | null;
  /** Open edit mode as a new history entry. */
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode, selecting the saved template, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
};

/**
 * The one draft the browser keeps: it survives moving to another entity (the unsaved bar offers it
 * back) and the reader remounting. `serial` remounts the editor for each new draft.
 */
type DraftSlot = {
  serial: number;
  /** The campaign it was started in; elsewhere it stays parked until the GM returns. */
  campaignId: number | null;
  campaignName: string;
  edit: EditLocation;
  /** What the sheet renders under the draft: the template as loaded, or a homebrew shell. */
  entity: DnD5eEntityDetails;
  state: EntityDraftState;
  save: EntitySaveProgress;
  /** The editor left open when the reader unmounted, with its input; mutated by the editor. */
  buffer: EditorBuffer;
  /** Where a created entity lives; this campaign only and hidden unless the GM changes it. */
  placement: CompendiumPlacement;
  /**
   * The template a "Duplicate" draft was copied from; its save records it as the original. A player
   * character has no duplicate on the server, so its copy saves as a plain new template.
   */
  derivedFromId?: number;
};

const sameEdit = (left: EditLocation, right: EditLocation) =>
  left.target === right.target && (left.target !== "new" || left.from === right.from);

/** A sheet for a draft that has no template yet. */
const newEntityShell = (draft: EntityDraft): DnD5eEntityDetails => ({
  ...createDefaultEntity(draft.role),
  templateId: 0,
  createdAt: "",
  source: "homebrew",
  imported: false,
  locallyEdited: false,
});

const draftName = (slot: DraftSlot) => slot.state.draft.name.trim() || (slot.edit.target === "new" ? "a new entity" : slot.entity.name);

/** An entry of the previous campaign's list, without that campaign's visibility state. */
const withoutGm = (summary: DnD5eEntitySummary): DnD5eEntitySummary => ({ ...summary, gm: undefined });

/** Whether saving creates an entity: a new one or a duplicate of a player character. */
const createsEntity = (slot: DraftSlot) => slot.edit.target === "new";
const isWorthKeepingEntity = (slot: DraftSlot) => isWorthKeeping(slot)
  || (createsEntity(slot) && JSON.stringify(slot.placement) !== JSON.stringify(defaultPlacement(slot.campaignId)));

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
  const buildOpen = building === `${campaignId}:${selectedId}`;
  const mayLeaveBuild = () => sheetNavigation.leaveGuard?.current?.() !== false;
  const campaign = useSelectedCampaign();
  const campaignList = useCampaignList();
  const campaignName = (id: number) => campaignList.find(item => item.id === id)?.name ?? `campaign ${id}`;
  // After a campaign switch the previous list stands in until the new one loads, so an open sheet
  // (and an inventory being edited) stays mounted. Authoring waits for the new campaign's list.
  const { data: answered, isLoading, isPlaceholderData: switching, error } =
    useDnD5eEntitySummaries(campaignId, { enabled: hasBeenActive, keepPrevious: true });
  const entities = useMemo(() => switching ? answered?.map(withoutGm) : answered, [answered, switching]);
  const [filters, setFilters] = useState<EntityFilterState>(EMPTY_ENTITY_FILTERS);
  const [sort, setSort] = useState<EntitySort>("name");
  const showingNew = editing?.target === "new";

  // The draft slot. It is created from the URL's edit location once its template has loaded, and
  // kept while it is worth keeping; otherwise it is dropped when edit mode ends.
  const [slot, setSlot] = useState<DraftSlot | null>(null);
  const [serial, setSerial] = useState(0);
  const known = (id: number | null) => !switching && id !== null && (answered?.some(entity => entity.templateId === id) ?? false);
  const editTarget = editing && editing.target !== "new" && known(editing.target) ? editing.target : 0;
  const duplicateFrom = showingNew && known(editing.from) ? editing.from ?? 0 : 0;
  const { data: editEntity } = useDnD5eEntity(editTarget);
  const { data: fromEntity, error: fromError } = useDnD5eEntity(duplicateFrom);
  const parked = slot !== null && slot.campaignId !== campaignId;
  const slotShown = slot !== null && !parked && editing !== null && sameEdit(slot.edit, editing);
  // On narrow screens the editor is always in the open reader, also after Forward to the selected
  // row's edit URL or a resize from the desktop layout. Closing the reader ends edit mode first.
  const detailState = useBrowserDetail({
    selectedId: showingNew ? `new:${editing.from ?? ""}` : selectedId,
    keepOpen: slotShown || buildOpen,
  });
  const slotScope = { campaignId, campaignName: campaign?.name ?? "the shared library", placement: defaultPlacement(campaignId) };
  if (!slotShown) {
    if (slot && !parked && !isWorthKeepingEntity(slot)) {
      setSlot(null);
    } else if (!slot && editing) {
      if (editing.target === "new" && (editing.from === null || fromEntity)) {
        const draft = fromEntity ? duplicateEntity(fromEntity) : createDefaultEntity();
        setSerial(serial + 1);
        setSlot({
          serial,
          ...slotScope,
          edit: editing,
          ...(fromEntity && fromEntity.role !== "pc" ? { derivedFromId: fromEntity.templateId } : {}),
          entity: newEntityShell(draft),
          state: createEntityDraftState({ target: "new", entity: draft }),
          save: { pending: false, error: null },
          buffer: createEditorBuffer(),
        });
      } else if (editing.target !== "new" && editEntity) {
        setSerial(serial + 1);
        setSlot({
          serial,
          ...slotScope,
          edit: editing,
          entity: editEntity,
          state: createEntityDraftState({ target: editing.target, entity: editEntity }),
          save: { pending: false, error: null },
          buffer: createEditorBuffer(),
        });
      }
    }
  }
  const slotRef = useRef(slot);
  const hasSlot = slot !== null;
  useUnloadWarning(hasSlot, () => slotRef.current !== null && isWorthKeepingEntity(slotRef.current));
  const campaignRef = useRef(campaignId);
  useLayoutEffect(() => { campaignRef.current = campaignId; }, [campaignId]);
  const editingRef = useRef(editing);
  useEffect(() => {
    slotRef.current = slot;
  }, [slot]);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  const editorRef = useRef<EntityEditorHandle>(null);
  const updateDraft = useCallback((serial: number, state: EntityDraftState) =>
    setSlot(current => current?.serial === serial ? { ...current, state } : current), []);
  const updateSave = useCallback((serial: number, save: EntitySaveProgress) =>
    setSlot(current => current?.serial === serial ? { ...current, save } : current), []);
  const updatePlacement = useCallback((serial: number, placement: CompendiumPlacement) =>
    setSlot(current => current?.serial === serial ? { ...current, placement } : current), []);
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const finishSave = useCallback((serial: number, saved: DnD5eEntityDetails, renamed?: RenameResult) => {
    const origin = slotRef.current;
    if (!origin || origin.serial !== serial) return;
    setSlot(current => current?.serial === serial ? null : current);
    setRepaired(repairedBy(saved.name, renamed));
    // The URL names the saved template, unless the GM has since switched campaigns.
    if (editingRef.current && sameEdit(origin.edit, editingRef.current)) {
      const inOrigin = campaignRef.current === origin.campaignId;
      if (inOrigin && createsEntity(origin) && saved.role === "pc") setSetupId(saved.templateId);
      onEditEnd(inOrigin ? saved.templateId : undefined);
    }
  }, [onEditEnd]);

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
  // A selection the filters hide (after a save, or from a link) stays open beside the list.
  const hiddenSelection = !switching && selectedSummary && !visibleEntities.some(entity => entity.templateId === selectedSummary.templateId)
    ? selectedSummary
    : undefined;

  const newEntityButton = (
    <CreateButton onClick={() => {
      if (!mayLeaveBuild()) return;
      setBuilding(undefined);
      onEdit({ target: "new", from: null });
    }}>
      New entity
    </CreateButton>
  );
  const endEdit = (selected?: number | null) => {
    setSlot(null);
    onEditEnd(selected);
  };

  const keptSlot = slot && !slotShown && (parked || isWorthKeepingEntity(slot)) ? slot : null;
  const parkedSlot = keptSlot && parked ? keptSlot : null;
  const unsavedBar = keptSlot && (
    <UnsavedBar
      name={parkedSlot ? `${draftName(keptSlot)} (${parkedSlot.campaignName})` : draftName(keptSlot)}
      onResume={parkedSlot ? undefined : () => onEdit(keptSlot.edit)}
      onDiscard={() => {
        setSlot(null);
        if (parkedSlot && editing && sameEdit(keptSlot.edit, editing)) onEditEnd();
      }}
    />
  );
  const flushDetail = !slotShown && !(editing && slot) && !showingNew && !buildOpen
    && selectedSummary?.role === "pc" && scope.viewer.campaignId !== null;
  const flushSheet = flushDetail && !detailState.isNarrow;

  const detailProps = {
    selectedId, scope, onEdit, partyIds, visibilityActions, visibilityNotice, campaignName,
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
  if (slotShown) {
    const target = slot.edit.target;
    const inventory = target !== "new" && hasInventory(slot.entity)
      && <InventorySection entityId={target} scope={scope} canEdit />;
    const stored = target === "new" ? undefined : entities?.find(entity => entity.templateId === target);
    const storedActions = stored && !createsEntity(slot) ? visibilityActions(stored) : [];
    detail = (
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
        actions={storedActions.length > 0 && <ActionMenu label={`Actions for ${slot.entity.name}`} items={storedActions} />}
        onCancel={() => endEdit()}
        onSaved={(saved, renamed) => finishSave(slot.serial, saved, renamed)}
      >
        {inventory}
      </EntityEditor>
    );
  } else if (editing && slot) {
    // Another entity's changes, or a draft from another campaign, are kept aside; edit mode here
    // starts once they are resumed or discarded.
    detail = (
      <>
        <p className={browserStyles.status}>{parkedSlot
          ? `Return to ${parkedSlot.campaignName} to continue this draft, or discard it.`
          : `Save or discard the unsaved changes to ${draftName(slot)} before ${editing.target === "new" ? "starting another entity" : "editing this one"}.`}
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

  let content: React.ReactNode;
  if (isLoading || !hasBeenActive) {
    content = <p className={browserStyles.status}>Loading entities…</p>;
  } else if (error) {
    content = <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  } else if ((!entities || entities.length === 0) && !editing && !keptSlot) {
    content = (
      <div className={browserStyles.status}>
        <p>No entities yet.</p>
        {newEntityButton}
      </div>
    );
  } else {
    const catalog = entities ?? [];
    content = (
      <BrowserLayout
        // Closing the narrow reader leaves edit mode; a draft with changes stays in the unsaved bar.
        detailState={{
          ...detailState,
          close: () => {
            if (!mayLeaveBuild() || (slotShown && editorRef.current?.settle() === false)) return;
            setBuilding(undefined);
            if (editing) onEditEnd(showingNew ? null : undefined);
            detailState.close();
          },
        }}
        toolbar={
          <EntityFilters
            filters={filters}
            onChange={setFilters}
            sort={sort}
            onSortChange={setSort}
            options={filterOptions}
            resultCount={visibleEntities.length}
            total={catalog.length}
            actions={newEntityButton}
          />
        }
        list={
          <>
            {unsavedBar}
            {hiddenSelection && (
              <p className={styles.hiddenSelection}>
                {hiddenSelection.name} is hidden by the current filters.
                <button type="button" className={browserStyles.secondaryButton} onClick={() => setFilters(EMPTY_ENTITY_FILTERS)}>
                  Show in list
                </button>
              </p>
            )}
            {switching ? (
              <p className={browserStyles.status}>Loading entities…</p>
            ) : catalog.length === 0 ? (
              <p className={browserStyles.status}>No entities yet.</p>
            ) : visibleEntities.length === 0 ? (
              <p className={browserStyles.status}>No entities match.</p>
            ) : (
              <EntityList
                entities={visibleEntities}
                label="Entities"
                partyIds={partyIds}
                selectedId={selectedId}
                onSelect={(id, via) => {
                  if (id !== selectedId && !mayLeaveBuild()) return;
                  if (slotShown && editorRef.current?.settle() === false) return;
                  if (id !== selectedId) setBuilding(undefined);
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
        detailLabel="Entity details"
        dialogTitle={slotShown && slot.edit.target === "new" ? "New entity" : selectedSummary?.name ?? "Entity"}
        // Only while shown: following an inventory link to an item must not leave this dialog over Items.
        // The campaigns dialog takes over the narrow reader's dialog until it closes.
        hasSelection={isActive && (selectedSummary !== undefined || showingNew) && overlay === null}
        flushDetail={flushDetail}
      />
    );
  }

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
            if (slot?.edit.target === overlay.summary.templateId) setSlot(null);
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
            if (slot?.edit.target === overlay.summary.templateId) setSlot(null);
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
          "imageUrl", "creatureType", "typeTags", "cr", "hpFormula", "speeds", "saves", "skills",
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
  summary?: DnD5eEntitySummary;
  selectedId: number | null;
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
  summary, selectedId, scope, onEdit, partyIds, visibilityActions, visibilityNotice, campaignName, onProvenance, canAuthor, isActive,
  sheetNavigation, onBuildOpen, onBuildSetup, onBuildClose, flush,
}) => {
  // Only a template in the index is loaded; an unknown ID shows a message instead of a failed request.
  const { data: entity, error, isLoading } = useDnD5eEntity(summary?.templateId ?? 0);

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select an entity to see its details.</p>;
  if (!summary) return <p className={browserStyles.status}>That entity is not in the compendium.</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  if (isLoading || !entity) return <p className={browserStyles.status}>Loading {summary.name}…</p>;
  const isPc = entity.role === "pc";
  // A player character is reset, copied and removed through its sheet and party, not here.
  const shared = provenanceActions({
    origin: originOf(summary),
    open: kind => onProvenance(kind, summary),
    without: isPc ? ["reset", "duplicate", "delete"] : ["duplicate"],
  });
  const headerAction = canAuthor && (
    <ActionMenu
      label={`Actions for ${entity.name}`}
      items={[
        // A PC sheet edits its build. Without a campaign there is no PC sheet, so a PC keeps the stat-block editor.
        ...(isPc && scope.viewer.campaignId !== null
          ? (onBuildOpen ? [{ label: "Edit build", icon: <MdEdit />, onSelect: onBuildOpen }] : [])
          : [{ label: "Edit", icon: <MdEdit />, onSelect: () => onEdit({ target: entity.templateId, from: null }) }]),
        { label: "Duplicate", icon: <MdContentCopy />, onSelect: () => onEdit({ target: "new", from: entity.templateId }) },
        ...shared.reset,
        ...visibilityActions(summary),
        ...shared.remove,
      ]}
    />
  );
  // The GM's campaigns and visibility line, worded as for items and spells.
  const scopeLine = summary.gm ? itemScopeLine({ ...summary.gm, hiddenByFamily: false }, campaignName) : null;
  const notice = (
    <>
      <ProvenanceNote origin={originOf(summary)} source={summary.source} />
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
    <EntitySheet entity={entity} headerAction={headerAction} inParty={partyIds.has(entity.templateId)} notice={notice}>
      {inventory}
    </EntitySheet>
  );
};
