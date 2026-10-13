import React from 'react';
import styles from "./CollectionsGrid.module.css";
import { CollectionType } from "shared/audio/types.js";
import { DragDropProps } from 'src/types/dragDropProps.js';
import { CollectionItemsDisplay } from '../../CollectionItemsDisplay/CollectionItemsDisplay.js';

const SECTION_TITLES: Record<CollectionType, string> = {
  playlist: "Playlists",
  sfx: "Sound effects",
  ambience: "Ambience",
  macro: "Macros",
};

interface CollectionsGridProps extends DragDropProps {
  // Data props
  collectionType: CollectionType;
  // Action handlers
  onItemClick: (itemId: number) => void;
  // Drag drop props
  dropZoneId?: string | null; 
  acceptedDropTypes?: string[]; 
}

const CollectionsGrid: React.FC<CollectionsGridProps> = ({
  // Data props
  collectionType,
  // Action handlers
  onItemClick,
  // Drag drop props
  isDragSource,
  isDropTarget = false,
}) => {
 
  return (
    <div className={styles.collectionsGridView}>
      <h2 className={styles.heading} data-type={collectionType}>
        <span className={styles.dot} aria-hidden="true" />
        {SECTION_TITLES[collectionType]}
      </h2>
      <CollectionItemsDisplay
        collectionId={-1}
        collectionType={collectionType}
        view="grid"
        showToggle={false}
        showActions={true}
        onItemClick={onItemClick}
        isDragSource={isDragSource}
        isDropTarget={isDropTarget}
      />
    </div>
  );
};

export default CollectionsGrid;