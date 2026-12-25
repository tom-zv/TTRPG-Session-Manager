import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CollectionType } from "shared/audio/types.js";
import { collectionKeys, getApiForType, useAddToCollection } from "../../api/collections/index.js";
import type { AudioItem } from "../../types/AudioItem.js";
import { dropPosition, newMembers } from "./deckItems.js";

/**
 * Adds items to the end of a collection that need not be on screen. The end is read from fresh
 * members and the adds of a type run one after the other, so quick adds keep their order. Items
 * already in the collection are skipped rather than moved to the end. Resolves to how many were added.
 */
export function useAppendToCollection(type: CollectionType) {
  const queryClient = useQueryClient();
  const { mutateAsync: addToCollection } = useAddToCollection(type);
  return useMutation({
    scope: { id: `append-${type}` },
    mutationFn: async ({ collectionId, items }: { collectionId: number; items: AudioItem[] }) => {
      const detail = await queryClient.fetchQuery({
        queryKey: collectionKeys.collection(type, collectionId),
        queryFn: () => getApiForType(type).getCollectionById(collectionId, true),
      });
      const members = detail.items ?? [];
      const added = newMembers(items, members);
      if (added.length > 0) {
        await addToCollection({ collectionId, items: added, position: dropPosition(members, undefined) });
      }
      return added.length;
    },
    onError: (error) => console.error(`Error adding to ${type} collection:`, error),
  });
}
