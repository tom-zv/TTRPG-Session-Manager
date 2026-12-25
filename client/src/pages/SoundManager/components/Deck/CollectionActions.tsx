import React from "react";
import type { AudioCollection } from "../../types/AudioItem.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import { useCollectionDialogs } from "./useCollectionDialogs.js";
import type { DeckType } from "./useDeckCollections.js";
import styles from "./Deck.module.css";

type CollectionActionsProps = {
  type: DeckType;
  collection: AudioCollection;
};

/** The deck header's "⋮" for the selected collection: edit it, or delete it after a confirm. */
export const CollectionActions: React.FC<CollectionActionsProps> = ({ type, collection }) => {
  const { edit, askToDelete, dialogs } = useCollectionDialogs(type);

  return (
    <>
      <ItemActions
        item={collection}
        collectionId={-1}
        onEditClick={() => edit(collection)}
        removeItems={() => askToDelete(collection)}
        removeLabel="Delete collection"
        triggerClassName={styles.headerMenu}
      />
      {dialogs}
    </>
  );
};
