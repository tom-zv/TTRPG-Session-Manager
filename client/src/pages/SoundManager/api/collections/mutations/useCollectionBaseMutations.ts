import { useQueryClient, useMutation } from "@tanstack/react-query";
import { CollectionType } from "shared/audio/types.js";
import { AudioCollection } from "../../../types/AudioItem.js";
import { getApiForType, collectionKeys, collectionListWriteKey } from "../useCollectionQueries.js";
import { refreshPacks } from "../../packs/usePacks.js";
import { refreshCollectionQueries, rollbackOptimisticEntry } from "../refreshCollections.js";
import { invalidateMacroQueries } from "../useSfxMutations.js";
import { forgetDeletedMacro, playlistModule } from "../../../services/AudioService/playback.js";

/* useCollectionBaseMutations.ts
 * Mutation hooks for basic CRUD operations on collections using React Query
 ****************************************************************************************************************/

// Create a new collection
export const useCreateCollection = (type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationKey: type === "macro" ? undefined : collectionListWriteKey,
    mutationFn: ({
      name,
      description,
    }: {
      name: string;
      description?: string;
    }) => api.createCollection(name, description),
    onMutate: async (newCollection) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({ queryKey: collectionKeys.type(type) });
      // Save previous value
      const previousCollections = queryClient.getQueryData<AudioCollection>(
        collectionKeys.type(type)
      );
      let wroteOptimistic = false;
      // Optimistic update
      const optimisticCollections = queryClient.setQueryData<AudioCollection>(collectionKeys.type(type), (old) => {
        // If old is undefined, initialize with a new virtual collection
        if (!old) {
          wroteOptimistic = true;
          return {
            id: -1,
            type: type,
            name: `All ${type}s`,
            items: [newCollection],
          } as unknown as AudioCollection;
        }

        // If old is already a virtual collection (with items array)
        if (old.items) {
          wroteOptimistic = true;
          return {
            ...old,
            items: [...old.items, newCollection],
          } as AudioCollection;
        }

        // If old is an array (unlikely but for safety)
        if (Array.isArray(old)) {
          wroteOptimistic = true;
          return [...old, newCollection] as unknown as AudioCollection;
        }

        // Default fallback
        return old;
      });
      // return saved value in context object
      return {
        previousCollections,
        optimisticCollections: wroteOptimistic ? optimisticCollections : undefined,
      };
    },
    onError: (_err, _newCollection, context) => {
      rollbackOptimisticEntry(
        queryClient,
        collectionKeys.type(type),
        context?.optimisticCollections,
        context?.previousCollections
      );
    },
    onSettled: () => {
      // Cancel obsolete reads and invalidate the collections list query to refetch
      void refreshCollectionQueries(queryClient, { queryKey: collectionKeys.type(type) });
    },
  });
};

export const useUpdateCollection = (type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);
  return useMutation({
    mutationKey: type === "macro" ? undefined : collectionListWriteKey,
    mutationFn: async ({
      id,
      name,
      description,
      imageUrl,
    }: {
      id: number;
      name?: string;
      description?: string;
      imageUrl?: string;
    }) => {
      return await api.updateCollection(id, name, description, imageUrl);
    },
    onMutate: async ({ id, name, description, imageUrl }) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({
        queryKey: collectionKeys.collection(type, id),
      });
      // Save previous value
      const previousCollection = queryClient.getQueryData<AudioCollection>(
        collectionKeys.collection(type, id)
      );
      // Only optimistically update when the detail is already cached
      let wroteOptimistic = false;
      const optimisticCollection = previousCollection
        ? queryClient.setQueryData<AudioCollection>(
            collectionKeys.collection(type, id),
            (old) => {
              if (!old) return old;
              wroteOptimistic = true;
              return {
                ...old,
                ...(name !== undefined ? { name } : {}),
                ...(description !== undefined ? { description } : {}),
                ...(imageUrl !== undefined ? { imageUrl } : {}),
              };
            }
          )
        : undefined;
      // return saved value in context object
      return {
        previousCollection,
        optimisticCollection: wroteOptimistic ? optimisticCollection : undefined,
      };
    },
    onError: (_err, { id }, context) => {
      rollbackOptimisticEntry(
        queryClient,
        collectionKeys.collection(type, id),
        context?.optimisticCollection,
        context?.previousCollection
      );
    },
    onSettled: (_data, _err, { id }) => {
      if (type === "macro") {
        void invalidateMacroQueries(queryClient, id);
        return;
      }
      void refreshPacks(queryClient);
      // Prefix-refreshes both the collections list and the detail query
      void refreshCollectionQueries(queryClient, { queryKey: collectionKeys.type(type) });
    },
  });
};

// Delete a collection
export const useDeleteCollections = (type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationKey: type === "macro" ? undefined : collectionListWriteKey,
    mutationFn: async ({ ids }: { ids: number[] }) => {
      // Every delete settles before the refresh, and each success ends that item's playback
      // even when another in the batch fails.
      const results = await Promise.allSettled(
        ids.map(async (id) => {
          await api.deleteCollection(id);
          if (type === "playlist") playlistModule.handlePlaylistDeleted(id);
          if (type === "macro") forgetDeletedMacro(id);
        })
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
    onMutate: async ({ ids }) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({ queryKey: collectionKeys.type(type) });
      // Save previous value
      const previousCollections = queryClient.getQueryData<AudioCollection>(
        collectionKeys.type(type)
      );
      let wroteOptimistic = false;
      // Optimistic update - remove collections with matching ids
      const optimisticCollections = previousCollections
        ? queryClient.setQueryData<AudioCollection>(collectionKeys.type(type), (old) => {
            if (!old) return old;

            // If old is a virtual collection with items array
            if (old.items) {
              wroteOptimistic = true;
              return {
                ...old,
                items: old.items.filter(
                  (collection) => !ids.includes(collection.id)
                ),
              };
            }

            // If old is an array of collections directly
            if (Array.isArray(old)) {
              wroteOptimistic = true;
              return old.filter(
                (collection) => !ids.includes(collection.id)
              ) as unknown as AudioCollection;
            }

            // Default fallback - return old unchanged if we can't determine structure
            return old;
          })
        : undefined;
      // return saved value in context object
      return {
        previousCollections,
        optimisticCollections: wroteOptimistic ? optimisticCollections : undefined,
      };
    },
    onError: (_err, _vars, context) => {
      rollbackOptimisticEntry(
        queryClient,
        collectionKeys.type(type),
        context?.optimisticCollections,
        context?.previousCollections
      );
    },
    onSettled: (_data, _err, { ids }) => {
      if (type === "macro") {
        void invalidateMacroQueries(queryClient, ids);
        return;
      }
      void refreshPacks(queryClient);
      // Cancel obsolete reads and invalidate the collections list query to refetch
      void refreshCollectionQueries(queryClient, { queryKey: collectionKeys.type(type) });
    },
  });
};