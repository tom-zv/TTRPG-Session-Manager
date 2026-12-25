import React, { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MdContentCopy, MdEdit, MdPersonAdd } from "react-icons/md";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { HOMEBREW_ITEM_SOURCE, type Item, type ItemDetails, type ItemRow, type ItemWriteResult } from "shared/domain/dnd5e/item.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { reachesOtherCampaigns, type ItemMutationScope } from "../../api/query/itemCache.js";
import { ITEM_KEYS, type ItemViewer } from "../../api/query/itemKeys.js";
import { OFFICIAL_KEYS } from "../../api/query/keys.js";
import { ItemApi } from "../../api/itemApi.js";
import {
  useDeleteItem,
  useDuplicateItem,
  useItem,
  useItemIndex,
  useItemUsage,
  useSetItemCampaigns,
  useResetItem,
  useSetItemVisibility,
  type ItemIndexFilters,
} from "../../api/query/useItemQueries.js";
import { useDebouncedValue } from "../../../../hooks/useDebouncedValue.js";
import type { EditLocation } from "../../hooks/useCompendiumUrl.js";
import { useMountedViewerScope } from "../../hooks/useMountedViewerScope.js";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { BrowserLayout, useBrowserDetail, type BrowserDetail } from "../browser/BrowserLayout.js";
import { BrowserList, type SelectVia } from "../browser/BrowserList.js";
import { BrowserListStatus } from "../browser/BrowserListStatus.js";
import { RecordMenu } from "../browser/RowMenu.js";
import { GiveItemDialog } from "./GiveItemDialog.js";
import { ItemCard } from "./ItemCard.js";
import { EMPTY_ITEM_FILTERS, ItemFilters, type ItemFilterState } from "./ItemFilters.js";
import { UnsavedBar } from "../sheetEditor/DraftSlot.js";
import { useDraftSlot, type DraftSlot } from "../sheetEditor/useDraftSlot.js";
import { PlacementFields } from "../sheetEditor/PlacementFields.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import { OriginBadge } from "../provenance/OriginBadge.js";
import { ProvenanceNote } from "../provenance/ProvenanceNote.js";
import { RenameNotice, repairedBy, type Repaired } from "../provenance/RenameNotice.js";
import { UsagePanel } from "../provenance/UsagePanel.js";
import { ProvenanceDialogs, provenanceActions, type ProvenanceAdapter, type ProvenanceOverlay } from "../provenance/provenanceActions.js";
import {
  ItemEditor,
  createItemDraftState,
  type ItemDraftState,
  type ItemEditorHandle,
  type ItemSaveProgress,
} from "./editor/ItemEditor.js";
import { blankItemDraft, itemToDraft } from "./editor/model/itemDraft.js";
import { capitalize } from "src/utils/text.js";
import { KIND_LABELS, formatItemLink, withEffectsInWords } from "./itemFormat.js";
import browserStyles from "../browser/Browser.module.css";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";
import { Badge } from "src/components/Badge/Badge.js";

type ItemBrowserProps = {
  /** The signed-in viewer and campaign; every item query is scoped to them. */
  viewer: ItemViewer;
  /** Keep filters and reader state while the page or tab is hidden. */
  isActive: boolean;
  /** The Compendium owns the selection and its URL (?item=<id>). */
  selectedId: number | null;
  onSelect: (id: number | null, via?: SelectVia) => void;
  /** The item in edit mode, from the URL (?item=<id>&edit=1, ?item=new&from=<id>); GMs only. */
  editing: EditLocation | null;
  /** Open edit mode as a new history entry. */
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode, selecting the saved item, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
};

/**
 * The one draft the browser keeps (see `useDraftSlot`): it also survives the tab being hidden.
 */
type ItemDraftSlot = DraftSlot<ItemDraftState, ItemSaveProgress> & {
  /** The stored item under the draft, or a homebrew shell (id 0) for a new one. */
  record: Item;
  /** The stored charges, which unchanged text keeps exactly. */
  originalCharges: ItemDetails["charges"];
};

/** The page of an item that is not saved yet: a concrete homebrew item, as every new item is. */
const newItemShell = (): Item => ({
  id: 0,
  kind: "concrete",
  origin: "homebrew",
  name: "",
  source: HOMEBREW_ITEM_SOURCE,
  rarity: "uncommon",
  requiresAttunement: false,
  aliases: [],
  details: {},
});

const slotName = (slot: ItemDraftSlot) => slot.state.draft.name.trim() || (slot.edit.target === "new" ? "a new item" : slot.record.name);

/** Wait this long after typing before searching the server. */
const SEARCH_DELAY_MS = 250;

function toIndexFilters(filters: ItemFilterState, query: string): ItemIndexFilters {
  const params: ItemIndexFilters = {};
  if (query) params.q = query;
  if (filters.kind) params.kinds = [filters.kind];
  if (filters.category) params.categories = [filters.category];
  if (filters.rarity) params.rarities = [filters.rarity];
  if (filters.source) params.sources = [filters.source];
  if (filters.origin) params.origins = [filters.origin];
  if (filters.attunement) params.attunement = true;
  // Unset, the server lists specifics only for a search: browsing shows families instead.
  if (filters.specifics) params.specifics = true;
  return params;
}

const itemId = (item: ItemRow) => item.id;

const renderItemRow = (item: ItemRow) => (
  <>
    <span className={browserStyles.rowName}>
      {item.name}
      {item.kind !== "concrete" && <Badge>{KIND_LABELS[item.kind]}</Badge>}
      <OriginBadge origin={item.origin} />
      {item.gm?.campaignIds !== undefined && <Badge appearance="outline">Some campaigns</Badge>}
      {item.gm && (item.gm.hidden || item.gm.hiddenByFamily) && <Badge appearance="outline">Hidden</Badge>}
    </span>
    <span className={browserStyles.rowMeta}>
      <span>{item.source}</span>
      {item.category && <span>{capitalize(item.category)}</span>}
      {item.rarity !== "none" && <span>{capitalize(item.rarity)}</span>}
      {/* A specific names its exact base printing, so two printings never look alike. */}
      {item.family && item.base && <span>{formatItemLink(item.base)}</span>}
    </span>
  </>
);

/**
 * The item catalog. The server filters and sorts the list; browsing shows named items,
 * base gear, groups and magic variants, and a search or the specifics filter adds the specific
 * items generated from variants. GMs also create, edit, duplicate, hide and delete items.
 */
export const ItemBrowser: React.FC<ItemBrowserProps> = ({ viewer, isActive, selectedId, onSelect, editing: requested, onEdit, onEditEnd }) => {
  const campaign = useSelectedCampaign();
  const [filters, setFilters] = useState<ItemFilterState>(EMPTY_ITEM_FILTERS);
  const query = useDebouncedValue(filters.search, SEARCH_DELAY_MS).trim();

  // Only a GM edits; a player's edit URL reads as the item itself.
  const editing = viewer.isGm ? requested : null;
  const showingNew = editing?.target === "new";
  // The draft slot, created from the URL's edit location once its item has loaded, and kept while
  // it is worth keeping (also while the tab is hidden); otherwise dropped when edit mode ends.
  const { data: editItem } = useItem(viewer, editing && editing.target !== "new" ? editing.target : null);
  const { data: fromItem, error: fromError } = useItem(viewer, showingNew ? editing.from : null);
  const slots = useDraftSlot<ItemDraftSlot>({
    editing,
    campaignId: viewer.campaignId,
    campaignName: campaign?.name ?? "the shared library",
    onEditEnd,
    create: (edit, base) => {
      // Families and groups are not duplicated: a new item is always concrete homebrew.
      const from = edit.target === "new" && fromItem?.kind === "concrete" ? fromItem : null;
      const record = edit.target === "new" ? (edit.from === null || from ? newItemShell() : null) : editItem ?? null;
      return record && {
        ...base,
        record,
        state: createItemDraftState(edit.target === "new"
          ? (from ? itemToDraft(from, { duplicate: true }) : blankItemDraft())
          : itemToDraft(record)),
        originalCharges: (from ?? (edit.target === "new" ? null : record))?.details.charges,
      };
    },
  });
  const [repaired, setRepaired] = useState<Repaired | null>(null);
  const finishSave = (serial: number, saved: Item, renamed?: RenameResult) =>
    slots.finishSave(serial, saved.id, () => setRepaired(repairedBy(saved.name, renamed)));
  const mutationScope = useMountedViewerScope(viewer);

  // On narrow screens the editor is always in the open reader; closing the reader ends edit mode.
  const detailState = useBrowserDetail({
    selectedId: showingNew ? `new:${editing.from ?? ""}` : selectedId,
    keepOpen: slots.shown !== null,
  });

  const queryClient = useQueryClient();
  const { userId, isGm, campaignId } = viewer;
  // Drop player reads when Items is left, so a deliberate return starts with current visibility.
  // Text references (links and their previews) belong to the documents that show them and are
  // read per visit; see ReferenceVisit.
  useLayoutEffect(() => {
    if (isActive || isGm) return;
    const references = ITEM_KEYS.references({ userId, isGm, campaignId });
    queryClient.removeQueries({
      queryKey: ITEM_KEYS.viewer({ userId, isGm, campaignId }),
      predicate: query => query.queryKey[references.length - 1] !== references.at(-1),
    });
  }, [isActive, isGm, queryClient, userId, campaignId]);

  // A GM's list stays mounted once shown: rebuilding thousands of rows makes each return slow. A
  // player's is dropped with its reads (above).
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);
  if (!isActive && !(isGm && hasBeenActive)) return null;
  const draft: DraftProps = {
    editing,
    slot: slots.shown,
    keptSlot: slots.kept,
    fromError,
    fromRefused: showingNew && fromItem !== undefined && fromItem !== null && fromItem.kind !== "concrete",
    onEdit,
    onEditEnd: slots.endEdit,
    onLeave: onEditEnd,
    onDiscard: slots.discard,
    onChange: slots.updateDraft,
    onSaveProgress: slots.updateSave,
    onPlacementChange: slots.updatePlacement,
    onSaved: finishSave,
  };
  return (
    <ItemCatalog
      isActive={isActive}
      selectedId={selectedId}
      onSelect={onSelect}
      filters={filters}
      setFilters={setFilters}
      indexFilters={toIndexFilters(filters, query)}
      detailState={detailState}
      mutationScope={mutationScope}
      draft={draft}
      repaired={repaired}
      onRepaired={setRepaired}
    />
  );
};

/** The draft slot as the catalog shows it: the editor, the unsaved bar, and how they report back. */
type DraftProps = {
  editing: EditLocation | null;
  /** The slot of the edit location the URL shows, or null. */
  slot: ItemDraftSlot | null;
  /** Another item's draft, kept aside: the unsaved bar offers it back. */
  keptSlot: ItemDraftSlot | null;
  fromError: Error | null;
  /** A duplicate of a family or group was asked for; only concrete items are duplicated. */
  fromRefused: boolean;
  onEdit: (edit: EditLocation) => void;
  /** Leave edit mode and drop the draft (Cancel, Discard). */
  onEditEnd: (selected?: number | null) => void;
  /**
   * Leave edit mode and keep the draft while it is worth keeping (changes, a save in flight, open
   * input): the unsaved bar offers it back, and a held save still settles against it.
   */
  onLeave: (selected?: number | null) => void;
  onDiscard: () => void;
  onChange: (serial: number, state: ItemDraftState) => void;
  onSaveProgress: (serial: number, save: ItemSaveProgress) => void;
  onPlacementChange: (serial: number, placement: CompendiumPlacement) => void;
  onSaved: (serial: number, saved: Item, renamed?: RenameResult) => void;
};

type ItemCatalogProps = Pick<ItemBrowserProps, "isActive" | "selectedId" | "onSelect"> & {
  filters: ItemFilterState;
  setFilters: (filters: ItemFilterState) => void;
  indexFilters: ItemIndexFilters;
  detailState: BrowserDetail;
  mutationScope: ItemMutationScope;
  draft: DraftProps;
  /** What the last save or reset repaired in other records, until dismissed. */
  repaired: Repaired | null;
  onRepaired: (repaired: Repaired | null) => void;
};

type ItemOverlay = { kind: ProvenanceOverlay | "give" | "campaigns"; item: Item };

/** While hidden it keeps only the list: it reads nothing, and the reader and dialogs are closed. */
const ItemCatalog: React.FC<ItemCatalogProps> = ({
  isActive, selectedId, onSelect, filters, setFilters, indexFilters, detailState, mutationScope, draft, repaired, onRepaired,
}) => {
  const { viewer } = mutationScope;
  const { isGm } = viewer;
  const { editing, slot, keptSlot } = draft;
  const showingNew = editing?.target === "new";
  const index = useItemIndex(viewer, indexFilters, { enabled: isActive });
  const { data: selected } = useItem(viewer, isActive ? selectedId : null);
  // The stored item as it is now (a visibility change while editing), under the draft.
  const { data: liveRecord } = useItem(viewer, isActive && slot && slot.record.id > 0 ? slot.record.id : null);
  const editorRef = useRef<ItemEditorHandle>(null);
  const visibility = useSetItemVisibility();
  const searchRef = useRef<HTMLInputElement>(null);
  const [overlay, setOverlay] = useState<ItemOverlay | null>(null);
  const overlayScope = `${viewer.campaignId}:${selectedId}`;
  const [seenOverlayScope, setSeenOverlayScope] = useState(overlayScope);
  if (overlayScope !== seenOverlayScope) {
    setSeenOverlayScope(overlayScope);
    setOverlay(null);
  }
  if (!isActive && overlay) setOverlay(null);

  const items = index.data?.items ?? [];
  const total = index.data?.total ?? 0;
  const filtered = Object.keys(indexFilters).length > 0 || filters.search.trim() !== "";
  const emptyCatalog = index.isSuccess && !index.isPlaceholderData && total === 0 && !filtered;

  // A selection the filters hide (from a link) stays open beside the list. Without filters the list
  // simply does not carry every record (generated specifics), so there is nothing to clear.
  // A generated specific is listed only under the specifics filter, so showing one turns it on.
  const hiddenSelection = filtered && index.isSuccess && !index.isPlaceholderData && selected && !items.some(item => item.id === selected.id)
    ? { name: selected.name, onShow: () => setFilters(selected.family ? { ...EMPTY_ITEM_FILTERS, specifics: true } : EMPTY_ITEM_FILTERS) }
    : undefined;

  const closeOverlay = () => setOverlay(null);
  const newItemButton = isGm && (
    <CreateButton onClick={() => draft.onEdit({ target: "new", from: null })} title="New item (n)" aria-keyshortcuts="n">
      New item
    </CreateButton>
  );

  useKeyboardShortcuts({
    id: "compendium-items-actions",
    title: "Compendium",
    priority: 11,
    enabled: isActive && isGm && !editing,
    shortcuts: [
      {
        id: "compendium-new-item",
        bindings: [{ key: "n" }],
        label: "New item",
        section: "view",
        action: () => {
          draft.onEdit({ target: "new", from: null });
        },
      },
      ...(selectedId !== null
        ? [
            {
              id: "compendium-edit-item",
              bindings: [{ key: "e" }],
              label: "Edit selected item",
              section: "view" as const,
              action: () => {
                draft.onEdit({ target: selectedId, from: null });
              },
            },
          ]
        : []),
    ],
  });
  const visibilityNotice = (item: Item) => (visibility.error && visibility.variables?.id === item.id
    && visibility.variables.scope.viewer.campaignId === viewer.campaignId
    ? <p className={browserStyles.statusError} role="alert">{visibility.error.message}</p>
    : undefined);
  const campaignList = useCampaignList();
  const visibilityActions = (item: Item): ActionMenuItem[] => item.gm
    ? campaignVisibilityActions({
      gm: item.gm,
      campaignId: viewer.campaignId,
      change: change => visibility.mutate({ id: item.id, change, scope: mutationScope }),
      // Which campaigns have it: only a concrete item that is not a generated specific may be listed.
      onCampaigns: item.kind === "concrete" && !item.family ? () => setOverlay({ kind: "campaigns", item }) : undefined,
    })
    : [];

  const parkedDraft = keptSlot && keptSlot.campaignId !== viewer.campaignId ? keptSlot : null;
  let detail: React.ReactNode;
  if (!isActive) {
    // The draft slot and its buffer keep unfinished work, so the editor and its popovers can go.
    detail = null;
  } else if (slot) {
    const record = liveRecord ?? slot.record;
    // Give and visibility are not part of the draft: they act on the stored item at once.
    const actions = record.id > 0 && (
      <RecordMenu
        recordId={record.id}
        label={`Actions for ${record.name}`}
        items={[
          ...(record.kind === "concrete"
            ? [{ label: "Give to character…", icon: <MdPersonAdd />, onSelect: () => setOverlay({ kind: "give", item: record }) }]
            : []),
          ...visibilityActions(record),
        ]}
      />
    );
    detail = (
      <ItemEditor
        ref={editorRef}
        key={slot.serial}
        record={record}
        state={slot.state}
        onChange={state => draft.onChange(slot.serial, state)}
        saveProgress={slot.save}
        onSaveProgress={progress => draft.onSaveProgress(slot.serial, progress)}
        buffer={slot.buffer}
        originalCharges={slot.originalCharges}
        mutationScope={mutationScope}
        placement={slot.placement}
        derivedFromId={slot.edit.target === "new" ? slot.edit.from ?? undefined : undefined}
        actions={actions}
        notice={record.id > 0 ? visibilityNotice(record) : (
          <PlacementFields
            noun="item"
            campaigns={campaignList}
            currentId={viewer.campaignId}
            placement={slot.placement}
            onChange={placement => draft.onPlacementChange(slot.serial, placement)}
            disabled={slot.save.pending}
          />
        )}
        onSelect={onSelect}
        onCancel={() => draft.onEditEnd()}
        onSaved={(saved, renamed) => draft.onSaved(slot.serial, saved, renamed)}
      />
    );
  } else if (editing && keptSlot) {
    // Another item's changes are kept aside; edit mode here starts once they are resumed or discarded.
    detail = (
      <>
        <p className={browserStyles.status}>{parkedDraft
          ? `Return to ${parkedDraft.campaignName} to continue this draft, or discard it.`
          : `Save or discard the unsaved changes to ${slotName(keptSlot)} before ${showingNew ? "starting another item" : "editing this one"}.`}
        </p>
        {!showingNew && <ItemDetail mutationScope={mutationScope} selectedId={selectedId} onSelect={onSelect} />}
      </>
    );
  } else if (showingNew) {
    detail = draft.fromError
      ? <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{draft.fromError.message}</p>
      : draft.fromRefused
        ? <p className={browserStyles.status}>Only concrete items can be duplicated.</p>
        : <p className={browserStyles.status}>Preparing a new item…</p>;
  } else {
    detail = (
      <ItemDetail
        mutationScope={mutationScope}
        selectedId={selectedId}
        onSelect={onSelect}
        visibilityActions={visibilityActions}
        visibilityNotice={visibilityNotice}
        actions={isGm ? {
          onEdit: item => draft.onEdit({ target: item.id, from: null }),
          onDuplicate: item => draft.onEdit({ target: "new", from: item.id }),
          onProvenance: (kind, item) => setOverlay({ kind, item }),
          onGive: item => setOverlay({ kind: "give", item }),
        } : undefined}
      />
    );
  }
  const unsavedBar = keptSlot && (
    <UnsavedBar
      name={parkedDraft ? `${slotName(keptSlot)} (${parkedDraft.campaignName})` : slotName(keptSlot)}
      onResume={parkedDraft ? undefined : () => draft.onEdit(keptSlot.edit)}
      onDiscard={draft.onDiscard}
      discardDisabled={keptSlot.save.pending}
    />
  );

  return (
    <>
      <BrowserLayout
        // Closing the narrow reader leaves edit mode; a draft with changes stays in the unsaved bar.
        detailState={{
          ...detailState,
          close: () => {
            if (slot && editorRef.current?.settle() === false) return;
            if (editing) draft.onLeave(showingNew ? null : undefined);
            detailState.close();
          },
        }}
        toolbar={
          <ItemFilters
            filters={filters}
            onChange={setFilters}
            facets={index.data?.facets}
            searchRef={searchRef}
            total={index.data ? total : undefined}
            actions={!emptyCatalog && newItemButton}
          />
        }
        list={
          <>
            {unsavedBar}
            <BrowserListStatus
              plural="items"
              hidden={hiddenSelection}
              failed={index.error ? { message: index.error.message, onRetry: () => void index.refetch() } : undefined}
              loading={index.isLoading}
              empty={emptyCatalog ? {
                text: "No items are in the catalog yet.",
                hint: isGm && <>Import them on the server with <code>npm run import:5etools:items</code>.</>,
                action: newItemButton,
              } : undefined}
              noMatch={index.isSuccess && !emptyCatalog && items.length === 0}
            />
            {items.length > 0 && (
              <BrowserList
                items={items}
                getId={itemId}
                renderRow={renderItemRow}
                label="Items"
                idPrefix="item-option"
                selectedId={selectedId}
                onSelect={(id, via) => {
                  if (slot && editorRef.current?.settle() === false) return;
                  onSelect(id, via);
                  detailState.onRowSelected(id, via);
                }}
                onActivate={detailState.open}
              />
            )}
          </>
        }
        detail={<>
          <RenameNotice repaired={repaired} onDismiss={() => onRepaired(null)} />
          {detail}
        </>}
        detailLabel="Item details"
        rowMenus={isGm}
        dialogTitle={slot && showingNew ? "New item" : selected?.name ?? "Item"}
        // A give or delete confirmation takes over the narrow reader's dialog until it closes.
        hasSelection={isActive && (selectedId !== null || showingNew) && overlay === null}
      />
      {overlay?.kind === "give" ? (
        <GiveItemDialog item={overlay.item} scope={mutationScope} onClose={closeOverlay} />
      ) : overlay?.kind === "campaigns" ? (
        <ItemCampaignsDialog
          item={overlay.item}
          mutationScope={mutationScope}
          onClose={closeOverlay}
          onRemoved={() => {
            closeOverlay();
            detailState.close();
            onSelect(null);
          }}
        />
      ) : overlay ? (
        <ItemProvenanceDialogs
          item={overlay.item}
          overlay={overlay.kind as ProvenanceOverlay}
          mutationScope={mutationScope}
          onClose={closeOverlay}
          onReset={({ item, renamed }) => onRepaired(repairedBy(item.name, renamed))}
          onDuplicated={copy => {
            // The copy is hidden and listed here; show it.
            onSelect(copy.id);
          }}
          onDeleted={() => {
            detailState.close();
            onSelect(null);
            window.setTimeout(() => searchRef.current?.focus(), 0);
          }}
        />
      ) : null}
    </>
  );
};

type ItemDetailActions = {
  onEdit: (item: Item) => void;
  /** A concrete item is copied through the editor, so its copy can be changed before it is saved. */
  onDuplicate: (item: Item) => void;
  /** Reset to official, Duplicate or Delete: each opens its dialog. */
  onProvenance: (kind: ProvenanceOverlay, item: Item) => void;
  /** Concrete items only: a family or group is given as one of its printings. */
  onGive: (item: Item) => void;
};

type ItemDetailProps = {
  mutationScope: ItemMutationScope;
  selectedId: number | null;
  onSelect: (id: number) => void;
  /** GM only. */
  actions?: ItemDetailActions;
  visibilityActions?: (item: Item) => ActionMenuItem[];
  visibilityNotice?: (item: Item) => React.ReactNode;
};

// Loaded by ID, not from the list: a link or a member may name an item the filtered list does not show.
const ItemDetail: React.FC<ItemDetailProps> = ({ mutationScope, selectedId, onSelect, actions, visibilityActions, visibilityNotice }) => {
  const { viewer } = mutationScope;
  const { data: item, error, isLoading } = useItem(viewer, selectedId);

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select an item to read it.</p>;
  if (isLoading) return <p className={browserStyles.status}>Loading item…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  // Hidden, deleted and missing items all read the same.
  if (!item) return <p className={browserStyles.status}>That item is not available.</p>;

  const shared = actions ? provenanceActions({
    origin: item.origin,
    open: kind => actions.onProvenance(kind, item),
    // A concrete item is copied into the editor instead (below); a family or group by the dialog.
    without: item.kind === "concrete" ? ["duplicate"] : [],
  }) : null;
  const menuItems: ActionMenuItem[] = actions && shared ? [
    { label: "Edit", icon: <MdEdit />, onSelect: () => actions.onEdit(item) },
    ...(item.kind === "concrete"
      ? [
        { label: "Give to character…", icon: <MdPersonAdd />, onSelect: () => actions.onGive(item) },
        { label: "Duplicate as homebrew", icon: <MdContentCopy />, onSelect: () => actions.onDuplicate(item) },
      ]
      : []),
    ...shared.reset,
    ...shared.duplicate,
    ...(visibilityActions ? visibilityActions(item) : []),
    ...shared.remove,
  ] : [];

  return (
    <ItemCard
      item={item}
      viewer={viewer}
      onSelect={onSelect}
      headerAction={actions ? <RecordMenu recordId={item.id} label={`Actions for ${item.name}`} items={menuItems} /> : undefined}
      notice={visibilityNotice?.(item)}
      provenance={<ProvenanceNote origin={item.origin} source={item.source} />}
      footer={actions ? <ItemUsagePanel viewer={viewer} itemId={item.id} /> : undefined}
    />
  );
};

const ItemUsagePanel: React.FC<{ viewer: ItemViewer; itemId: number }> = ({ viewer, itemId }) => {
  const { data, isLoading, error } = useItemUsage(viewer, itemId);
  return <UsagePanel usage={data} loading={isLoading} error={error?.message} />;
};

/** Reset, Duplicate and Delete for one item, wired to the item hooks. */
const ItemProvenanceDialogs: React.FC<{
  item: Item;
  overlay: ProvenanceOverlay;
  mutationScope: ItemMutationScope;
  onClose: () => void;
  onReset: (answer: ItemWriteResult) => void;
  onDuplicated: (copy: Item) => void;
  onDeleted: () => void;
}> = ({ item, overlay, mutationScope, onClose, onReset, onDuplicated, onDeleted }) => {
  const reset = useResetItem();
  const duplicate = useDuplicateItem();
  const remove = useDeleteItem();
  const { viewer } = mutationScope;
  const adapter: ProvenanceAdapter = {
    noun: "item",
    name: item.name,
    // The item in the shape of its write body; a specific's base link is the body's `baseItemId`.
    // Effects on both sides read as words.
    current: withEffectsInWords({ ...item, baseItemId: item.base?.id }),
    optionalKeys: ["page", "category", "attunementNote", "valueCp", "weightLb", "baseItemId"],
    officialKey: OFFICIAL_KEYS.item(viewer, item.id),
    loadOfficial: async () => withEffectsInWords(await ItemApi.getOfficial(item.id, viewer.campaignId)),
    reset: () => reset.mutateAsync({ id: item.id, scope: mutationScope }),
    duplicate: input => duplicate.mutateAsync({ id: item.id, input, scope: mutationScope }),
    remove: async () => {
      await remove.mutateAsync({ id: item.id, scope: mutationScope, shared: reachesOtherCampaigns(item.gm?.campaignIds) });
    },
    deleteNote: <>
      Inventories that list it keep their rows.
      {item.kind === "family" && " Its specific items leave the catalog with it."}
    </>,
  };
  return (
    <ProvenanceDialogs
      overlay={overlay}
      adapter={adapter}
      onClose={onClose}
      onReset={answer => onReset(answer as ItemWriteResult)}
      onDuplicated={copy => onDuplicated(copy as Item)}
      onDeleted={onDeleted}
    />
  );
};

/** A campaign taken off no longer has the item; when that is the current campaign, the item leaves this view. */
const ItemCampaignsDialog: React.FC<{ item: Item; mutationScope: ItemMutationScope; onClose: () => void; onRemoved: () => void }> = ({
  item,
  mutationScope,
  onClose,
  onRemoved,
}) => {
  const setCampaigns = useSetItemCampaigns();
  return (
    <CampaignsDialog
      name={item.name}
      initial={item.gm?.campaignIds ?? null}
      pending={setCampaigns.isPending}
      error={setCampaigns.error}
      onClose={onClose}
      onSave={campaignIds => setCampaigns.mutate(
        { id: item.id, campaignIds, scope: mutationScope },
        { onSuccess: saved => (saved ? onClose() : onRemoved()) },
      )}
    />
  );
};
