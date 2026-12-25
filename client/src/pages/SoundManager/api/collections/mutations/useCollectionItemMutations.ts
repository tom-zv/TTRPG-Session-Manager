import { ambienceModule } from "../../../services/AudioService/playback.js";
import { patchLibraryFile } from "../../files/useSoundLibrary.js";
import { useQueryClient, useMutation } from "@tanstack/react-query";
import { AudioCollection, AudioItem } from "../../../types/AudioItem.js";
import { CollectionType } from "shared/audio/types.js";
import { getApiForType, collectionKeys, ParentCollectionInfo } from "../useCollectionQueries.js";
import { refreshCollectionQueries, rollbackOptimisticEntry } from "../refreshCollections.js";
import { invalidateMacroQueries } from "../useSfxMutations.js";
import { updateAudioFile } from "../../files/fileApi.js";
import { AudioFileUI } from "../../../components/FolderTree/types.js";

/* useCollectionItemMutations.ts
 * Mutation hooks for managing items within collections using React Query
 ****************************************************************************************************************/

/** A file and a macro can share a numeric id, so a member is matched by kind and id. */
const memberKey = (item: Pick<AudioItem, "type" | "id">) =>
  `${item.type === "macro" ? "macro" : "file"}:${item.id}`;

export const useAddToCollection =(type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationFn: async (vars: {
      collectionId: number;
      items: AudioItem[];
      parentInfo?: ParentCollectionInfo;
      position?: number;      
    }) => {
      const { collectionId, items, position } = vars;

      // Get current collection to filter out existing items
      const currentCollection = queryClient.getQueryData(
        collectionKeys.collection(type, collectionId)
      ) as AudioCollection | undefined;

      // Filter out items that already exist in the collection
      const newItems = items.filter(
        (newItem) =>
          !currentCollection?.items?.some(
            (existing) => memberKey(existing) === memberKey(newItem)
          )
      );

      // If no new items to add, return early without making API call
      if (newItems.length === 0) {
        return true;
      }

      // Only send items that don't already exist to the API
      return await api.addToCollection(collectionId, newItems, position);
    },
  
    onError: () => {
      console.log(`[AddToCollection] Error occurred`);
    },
    onSettled: (_data, err, vars) => {
      // Cancel obsolete reads and invalidate the collection query to refetch updated data
      if (type === "macro") {
        void invalidateMacroQueries(queryClient, vars.collectionId);
      } else {
        void refreshCollectionQueries(queryClient, { queryKey: collectionKeys.type(type) });
      }

      if (err) {
        console.error(`[AddToCollection] Error during mutation:`, err);
      }
    },
  });
};

/**
 * Update file in a collection context
 */
export const useUpdateCollectionFile = (
  type: CollectionType,
  options?: {
    onGlobalFileUpdated?: (file: AudioFileUI) => void;
  }
) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationFn: async (vars: {
      id: number;
      collectionId: number;
      name?: string;
      url?: string;
      icon?: string | null;
      active?: boolean;
      volume?: number;
      delay?: number;
      parentInfo?: ParentCollectionInfo;
    }) => {
      const { collectionId, id: fileId, active, volume, delay, name, url, icon } = vars;

      const hasMembershipUpdate =
        active !== undefined || volume !== undefined || delay !== undefined;
      const hasGlobalUpdate =
        name !== undefined || url !== undefined || icon !== undefined;

      const results: boolean[] = [];
      let membershipCommitted = false;
      let globalCommitted = false;
      let updatedFile: AudioFileUI | undefined;

      try {
        // collection params update
        if (hasMembershipUpdate) {
          const collectionResult = await api.updateFile(collectionId, fileId, {
            active,
            volume,
            delay,
          });
          results.push(collectionResult);
          membershipCommitted = true;
        }

        // file params update
        if (hasGlobalUpdate) {
          updatedFile = await updateAudioFile(fileId, {
            name,
            url,
            icon,
          });
          results.push(!!updatedFile);
          globalCommitted = true;
        }
      } finally {
        if (globalCommitted) {
          void refreshCollectionQueries(queryClient, { queryKey: collectionKeys.all });
          if (updatedFile) {
            if (options?.onGlobalFileUpdated) options.onGlobalFileUpdated(updatedFile);
            else patchLibraryFile(queryClient, updatedFile);
          }
        } else if (membershipCommitted) {
          if (type === "macro") {
            void invalidateMacroQueries(queryClient, collectionId);
          } else {
            void refreshCollectionQueries(queryClient, {
              queryKey: collectionKeys.type(type),
            });
          }
        }
      }

      return results.every(Boolean);
    },
  });
};


export const useRemoveFromCollection = (type: CollectionType) => {
  const queryClient = useQueryClient();
  const api = getApiForType(type);

  return useMutation({
    mutationFn: async (vars: {
      collectionId: number;
      items: AudioItem[];
      parentInfo?: ParentCollectionInfo;
    }) => {
      const { collectionId, items } = vars;
      return await api.removeFilesFromCollection(collectionId, items);
    },
    onSuccess: (_data, { collectionId, items }) => {
      // A layer loops until stopped, and its switch goes away with the membership.
      if (type === "ambience") items.forEach(({ id }) => ambienceModule.deactivateAmbienceFile(collectionId, id));
    },
    onMutate: async ({ collectionId, items }) => {
      await queryClient.cancelQueries({
        queryKey: collectionKeys.collection(type, collectionId),
      });

      const previousCollection = queryClient.getQueryData<AudioCollection>(
        collectionKeys.collection(type, collectionId)
      );

      const itemKeysToRemove = new Set(items.map(memberKey));
      let wroteOptimistic = false;

      const optimisticCollection = queryClient.setQueryData(
        collectionKeys.collection(type, collectionId),
        (old: AudioCollection | undefined): AudioCollection | undefined => {
          if (!old || !old.items) return old;

          const itemsToRemove = old.items.filter((item) =>
            itemKeysToRemove.has(memberKey(item))
          );

          const removedPositions = itemsToRemove
            .map((item) => item.position ?? 0)
            .sort((a, b) => a - b);

          const remainingItems = old.items.filter(
            (item) => !itemKeysToRemove.has(memberKey(item))
          );

          const updatedRemainingItems = remainingItems.map((item) => ({
            ...item,
          }));

          const removedCountBefore: { [key: number]: number } = {};
          let count = 0;
          for (
            let i = 0;
            i <= updatedRemainingItems.length + removedPositions.length;
            i++
          ) {
            if (removedPositions.includes(i)) {
              count++;
            }
            removedCountBefore[i] = count;
          }

          updatedRemainingItems.forEach((item) => {
            const originalPos = item.position ?? 0;
            const removedBefore = removedCountBefore[originalPos] ?? 0;
            if (removedBefore > 0) {
              item.position = originalPos - removedBefore;
            }
          });

          updatedRemainingItems.sort(
            (a, b) => (a.position ?? 0) - (b.position ?? 0)
          );

          wroteOptimistic = true;
          return {
            ...old,
            items: updatedRemainingItems,
          };
        }
      );

      return {
        previousCollection,
        optimisticCollection: wroteOptimistic ? optimisticCollection : undefined,
      };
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
      if (type === "macro") {
        void invalidateMacroQueries(queryClient, vars.collectionId);
        return;
      }
      void refreshCollectionQueries(queryClient, {
        queryKey: collectionKeys.type(type),
      });
    },
  });
};

// Update a collections file volume
export const useUpdateFileVolume = (type: CollectionType) => {
  const api = getApiForType(type);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      collectionId, fileId, volume,
    }: {
      collectionId: number;
      fileId: number;
      volume: number;
    }) => {
      
      return await api.updateFile(collectionId, fileId, { volume });
    },
    onSettled: (_data, _err, vars) => {
      if (type === "macro") {
        void invalidateMacroQueries(queryClient, vars.collectionId);
        return;
      }
      void refreshCollectionQueries(queryClient, {
        queryKey: collectionKeys.type(type),
      });
    },
  });
};
