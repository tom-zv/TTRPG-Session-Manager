import React, { useState } from "react";
import { useDeleteCollections } from "../../api/collections/index.js";
import { useAmbienceAudio, useAudioItemControls } from "../../services/AudioService/AudioContext.js";
import type { AudioCollection } from "../../types/AudioItem.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import AudioItemEditDialog from "../AudioItemEditDialog/AudioItemEditDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import type { DeckType } from "./useDeckCollections.js";
import styles from "./Deck.module.css";

type CollectionActionsProps = {
  type: DeckType;
  collection: AudioCollection;
};

/** The deck header's "⋮" for the selected collection: edit it, or delete it after a confirm. */
export const CollectionActions: React.FC<CollectionActionsProps> = ({ type, collection }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const { mutate: deleteCollections } = useDeleteCollections(type);
  const { playingCollectionId } = useAmbienceAudio();
  const { toggleAudioItem } = useAudioItemControls();

  const confirmDelete = () => {
    setIsConfirmingDelete(false);
    // A deleted scene leaves no control to stop it, so stop it first (toggling the running scene
    // stops it).
    if (type === "ambience" && playingCollectionId === collection.id) toggleAudioItem(collection);
    deleteCollections({ ids: [collection.id] });
  };

  return (
    <>
      <ItemActions
        item={collection}
        collectionId={-1}
        onEditClick={() => setIsEditing(true)}
        removeItems={() => setIsConfirmingDelete(true)}
        removeLabel="Delete collection"
        triggerClassName={styles.headerMenu}
      />

      {isEditing && (
        <AudioItemEditDialog
          isOpen
          onClose={() => setIsEditing(false)}
          item={collection}
          parentCollectionId={-1}
          parentCollectionType={type}
        />
      )}

      <Dialog
        isOpen={isConfirmingDelete}
        onClose={() => setIsConfirmingDelete(false)}
        title={`Delete “${collection.name}”?`}
      >
        <p>
          The collection and its layout are deleted. The sound files stay in the library and in other
          collections.
        </p>
        <div className="dialog-footer">
          <Button
            variant="danger"
            onClick={confirmDelete}
          >
            Delete
          </Button>
          <Button onClick={() => setIsConfirmingDelete(false)}>Cancel</Button>
        </div>
      </Dialog>
    </>
  );
};
