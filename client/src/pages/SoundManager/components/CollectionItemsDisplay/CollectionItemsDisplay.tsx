import React, { useMemo, useState } from "react";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { AudioCollection, AudioItem, CollectionItemsDisplayProps } from "./types.js";
import ListView from "./components/ListView/ListView.js";
import StatusMessages from "./components/StatusMessages.js";
import { useAudioItems } from "./hooks/useAudioItems.js";
import {
  useCollectionQuery
} from "../../api/collections/useCollectionQueries.js";
import "./CollectionItemsDisplay.css";
import { useCollectionMutations } from "./hooks/useCollectionActions.js";
import { useDeleteFilesDialog } from "./hooks/useDeleteFilesDialog.js";
import AudioItemEditDialog from "../../components/AudioItemEditDialog/AudioItemEditDialog.js";

/* CollectionItemsDisplay Component
 * This component displays the contents of a collection (audio items) as a list (playlists, tracks,
 * macros). When collectionId is -1, it acts as a "virtual collection" showing all collections of a
 * type. The soundboard and ambience decks (components/Deck) draw their own grids.
 ******************************************************************************************************/

export const CollectionItemsDisplay: React.FC<CollectionItemsDisplayProps> = ({
  collectionType,
  collectionId,
  isSelectable = true,
  showActions = false,
  onItemClick,
  onPlayItem,
  isDragSource = false,
  isReorderable = false,
  isDropTarget = false,
  dropZoneId,
  acceptedDropTypes = [],
  itemFilter,
}) => {
  const [pendingDelete, setPendingDelete] = useState<AudioItem[] | null>(null);
  const [editingItemId, setEditingItemId] = useState<number | null>(null);

  const { data, isLoading, error, refetch } = useCollectionQuery(collectionType, collectionId);

  const collection = useMemo(() => {
    return (
      (data as AudioCollection) || {
        items: [],
        type: 'collection',
        audioType: collectionType,
        id: collectionId || -1,
        name: "",
      }
    );
  }, [data, collectionType, collectionId]);

  // A filter shows a subset whose row indexes are not positions, so it turns off reordering and
  // drops, which place items by the index of the row under the pointer.
  const isFiltered = itemFilter !== undefined;
  const items = useMemo(() => {
    const allItems = collection.items || [];
    return itemFilter ? allItems.filter(itemFilter) : allItems;
  }, [collection.items, itemFilter]);
  const visibleCollection = useMemo(
    () => (isFiltered ? { ...collection, items } : collection),
    [collection, isFiltered, items]
  );
  const {
    selectedItemIds,
    handleItemSelection,
    clearSelection,
  } = useAudioItems({
    items,
    onItemClick,
  });
  
  const {
    addItemsMutation,
    removeItemsMutation,
    updateItemPositionsMutation,
    createCollection,
  } = useCollectionMutations(collectionId, collectionType, {
    onRemoveSuccess: clearSelection,
  });

  const { askToDelete, deleteDialogs } = useDeleteFilesDialog(clearSelection);

  // Check for virtual collections
  const isVirtualCollection = collection.id < 0;

  const handleEditItem = (itemId: number) => {
    setEditingItemId(itemId);
  };

  // Handler for closing the edit dialog
  const handleCloseEditDialog = () => {
    setEditingItemId(null);
  };

  // Shared props for view components
  const viewProps = useMemo(
    () => ({
      // Data prop
      collection: visibleCollection,
      // UI state props
      selectedItemIds,
      showActions,
      // Event handlers
      addItems: addItemsMutation, 
      removeItems: collectionId === -1 && collectionType === "playlist" ? setPendingDelete : removeItemsMutation,
      onDeleteFiles: askToDelete,
      onItemSelect: isSelectable ? handleItemSelection : undefined,
      updateItemPosition: updateItemPositionsMutation, 
      // Create collection functionality
      createCollection: createCollection,
      // Drag and drop props
      isDragSource: isDragSource,
      isReorderable: isVirtualCollection || isFiltered ? false : isReorderable,
      isDropTarget: isVirtualCollection || isFiltered ? false : isDropTarget,
      dropZoneId: isVirtualCollection || isFiltered ? null : dropZoneId,
      acceptedDropTypes: acceptedDropTypes,

      onEditItem: handleEditItem,
    }),
    [
      visibleCollection,
      isFiltered,
      selectedItemIds,
      showActions,
      addItemsMutation,
      removeItemsMutation,
      collectionId,
      collectionType,
      askToDelete,
      updateItemPositionsMutation,
      handleItemSelection,
      isSelectable,
      createCollection,
      isVirtualCollection,
      isDragSource,
      isReorderable,
      isDropTarget,
      dropZoneId,
      acceptedDropTypes,
    ]
  );

  const editingItem = editingItemId === null ? undefined : items.find((item) => item.id === editingItemId);

  // Status message component for displaying loading, error or empty states
  const statusMessageElement = useMemo(() => {
    if (isLoading || error || items.length === 0) {
      return (
        <div className="collection-status-messages">
          <StatusMessages
            isLoading={isLoading}
            error={error}
            isEmpty={items.length === 0}
            onRetry={collectionType === "playlist" && collectionId > 0 ? () => void refetch() : undefined}
          />
        </div>
      );
    }
    return null;
  }, [isLoading, error, items.length, collectionType, collectionId, refetch]);

  return (
    <div className="collection-items-display">
      <div className="collection-items-display-header">

        {selectedItemIds.length > 0 && (
          <div className="selection-info" role="status">
            {selectedItemIds.length}{" "}
            {isVirtualCollection ? "collection" : "item"}
            {selectedItemIds.length !== 1 ? "s" : ""} selected
          </div>
        )}
      </div>

      {statusMessageElement}

      <ListView {...viewProps} onPlayItem={onPlayItem} onOpenItem={onItemClick} />

      {/* Render the edit dialog when an item is being edited */}
      {editingItem && (
        <AudioItemEditDialog
          isOpen={true}
          onClose={handleCloseEditDialog}
          item={editingItem}
          parentCollectionId={collection.id}
          parentCollectionType={collection.audioType}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          isOpen
          danger
          title={pendingDelete.length === 1
            ? `Delete “${pendingDelete[0].name}”?`
            : `Delete ${pendingDelete.length} playlists?`}
          message={
            <>
              {pendingDelete.length === 1
                ? "The playlist, its track order and its volumes are deleted."
                : <>
                    {pendingDelete.map(({ id, name }) => <React.Fragment key={id}>{name}<br /></React.Fragment>)}
                    <br />The playlists, their track orders and their volumes are deleted.
                  </>}
              {" "}The sound files stay in the library and in other collections.
            </>
          }
          confirmLabel="Delete"
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            setPendingDelete(null);
            removeItemsMutation(pendingDelete);
          }}
        />
      )}
      {deleteDialogs}
    </div>
  );
};
