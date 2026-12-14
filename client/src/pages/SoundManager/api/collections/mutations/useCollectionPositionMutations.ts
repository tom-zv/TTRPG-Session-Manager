import { blockMove, type FileMove } from "shared/domain/audio/blockMove.js";
import { useQueryClient, useMutation } from "@tanstack/react-query";
import { CollectionType } from "shared/audio/types.js";
import { AudioCollection } from "src/pages/SoundManager/types/AudioItem.js";
import { getApiForType, collectionKeys } from "../useCollectionQueries.js";
import { refreshCollectionQueries, rollbackOptimisticEntry } from "../refreshCollections.js";

/* useCollectionPositionMutations.ts
 * Mutation hooks for managing positions of items within collections using React Query
 ****************************************************************************************************************/

// Update item positions in a collection
export const useUpdateItemPositions = (type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationFn: ({ collectionId, ...move }: FileMove & { collectionId: number }) =>
      api.reorderFiles(collectionId, move),
    onMutate: async ({ collectionId, ...move }) => {
      const key = collectionKeys.collection(type, collectionId);
      await queryClient.cancelQueries({ queryKey: key });
      const previousCollection = queryClient.getQueryData<AudioCollection>(key);
      if (!previousCollection?.items) return;
      const ordered = blockMove(previousCollection.items, move);
      if (!ordered) return;

      const optimisticCollection = queryClient.setQueryData<AudioCollection>(key, {
        ...previousCollection,
        items: ordered.map((item, position) => ({ ...item, position })),
      });
      return { previousCollection, optimisticCollection };
    },
    onError: (_err, vars, context) => {
      rollbackOptimisticEntry(
        queryClient,
        collectionKeys.collection(type, vars.collectionId),
        context?.optimisticCollection,
        context?.previousCollection
      );
    },
    onSettled: (_data, _err, vars) => {
      void refreshCollectionQueries(queryClient, {
        queryKey: collectionKeys.collection(type, vars.collectionId),
      });
    },
  });
};