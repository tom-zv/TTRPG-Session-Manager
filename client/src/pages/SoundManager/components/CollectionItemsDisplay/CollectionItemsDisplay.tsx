import React, { useMemo, useState } from "react";
import { AudioCollection, CollectionItemsDisplayProps } from "./types.js";
import GridView from "./components/GridView/GridView.js";
import ListView from "./components/ListView/ListView.js";
import StatusMessages from "./components/StatusMessages.js";
import { useAudioItems } from "./hooks/useAudioItems.js";
import {
  useCollectionQuery
} from "../../api/collections/useCollectionQueries.js";
import "./CollectionItemsDisplay.css";
import { useCollectionMutations } from "./hooks/useCollectionActions.js";
import AudioItemEditDialog from "../../components/AudioItemEditDialog/AudioItemEditDialog.js";

/* CollectionItemsDisplay Component
 * This component displays the contents of a collection (audio items) in either grid or list view.
 * When collectionId is -1, it acts as a "virtual collection" showing all collections of a type.
 ******************************************************************************************************/

export const CollectionItemsDisplay: React.FC<CollectionItemsDisplayProps> = ({
  collectionType,
  collectionId,
  isSelectable = true,
  view = "grid",
  showHeaders = true,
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
  const [editingItemId, setEditingItemId] = useState<number | null>(null);

  const { data, isLoading, error } = useCollectionQuery(collectionType, collectionId);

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
    viewMode,
    selectedItemIds,
    handleItemSelection,
    clearSelection,
  } = useAudioItems({
    items,
    initialView: view,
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
      showHeaders,
      // Event handlers
      addItems: addItemsMutation, 
      removeItems: removeItemsMutation, 
      onItemSelect: isSelectable ? handleItemSelection : undefined,
      updateItemPosition: updateItemPositionsMutation, 
      // Create collection functionality
      createCollection: createCollection,
      // Drag and drop props
      isDragSource: isDragSource,
      isReorderable: isVirtualCollection || isFiltered ? false : isReorderable,
      isDropTarget: isFiltered ? false : isDropTarget,
      dropZoneId: isVirtualCollection || isFiltered ? null : dropZoneId,
      acceptedDropTypes: acceptedDropTypes,

      onEditItem: handleEditItem,
    }),
    [
      visibleCollection,
      isFiltered,
      selectedItemIds,
      showActions,
      showHeaders,
      addItemsMutation,
      removeItemsMutation,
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

  // Status message component for displaying loading, error or empty states
  const statusMessageElement = useMemo(() => {
    if (isLoading || error || items.length === 0) {
      return (
        <div className="collection-status-messages">
          <StatusMessages
            isLoading={isLoading}
            error={error}
            isEmpty={items.length === 0}
          />
        </div>
      );
    }
    return null;
  }, [isLoading, error, items.length]);

  return (
    <div className="collection-items-display">
      <div className="collection-items-display-header">

        {selectedItemIds.length > 0 && (
          <div className="selection-info">
            {selectedItemIds.length}{" "}
            {isVirtualCollection ? "collection" : "item"}
            {selectedItemIds.length !== 1 ? "s" : ""} selected
          </div>
        )}
      </div>

      {statusMessageElement}

      {viewMode === "grid" ? (
        <GridView {...viewProps} />
      ) : (
        <ListView {...viewProps} onPlayItem={onPlayItem} />
      )}

      {/* Render the edit dialog when an item is being edited */}
      {editingItemId && (
        <AudioItemEditDialog
          isOpen={true}
          onClose={handleCloseEditDialog}
          onEditClick={handleEditItem}
          item={items.find((item) => item.id === editingItemId)!}
          parentCollectionId={collection.id}
          parentCollectionType={collection.audioType}
        />
      )}
    </div>
  );
};

export default CollectionItemsDisplay;
