import { useQueryClient, useMutation, type QueryClient } from "@tanstack/react-query";
import { collectionKeys } from "./useCollectionQueries.js";
import { macroApi } from "./collectionApi.js";
import { refreshCollectionQueries } from "./refreshCollections.js";
import { AudioCollection, AudioMacro, isAudioCollection, isAudioMacro } from "../../types/AudioItem.js";

/** Does this cached sfx entry (a collection, or the list of all of them) contain the macro? */
const containsMacro = (data: unknown, macroId: number): boolean => {
  const items = (data as AudioCollection | undefined)?.items ?? [];
  return items.some(
    (item) =>
      (isAudioMacro(item) && item.id === macroId) ||
      (isAudioCollection(item) && !isAudioMacro(item) && !!item.items?.some((inner) => isAudioMacro(inner) && inner.id === macroId))
  );
};

/**
 * Refresh macro queries and every sfx query that either embeds any of the given macros or is still
 * awaiting its first read (so its macro membership is not yet known). Known unrelated decks stay
 * untouched.
 */
export function invalidateMacroQueries(
  queryClient: QueryClient,
  macroIds: number | readonly number[]
): Promise<void> {
  const ids = typeof macroIds === "number" ? [macroIds] : macroIds;
  const tasks: Promise<void>[] = [
    refreshCollectionQueries(queryClient, { queryKey: collectionKeys.type("macro") }),
  ];
  if (ids.length > 0) {
    tasks.push(
      refreshCollectionQueries(queryClient, {
        queryKey: collectionKeys.type("sfx"),
        predicate: (query) =>
          query.state.data === undefined
            ? query.state.fetchStatus === "fetching"
            : ids.some((id) => containsMacro(query.state.data, id)),
      })
    );
  }
  return Promise.all(tasks).then(() => undefined);
}

const latestMacroVolumeEdit = new Map<number, number>();
let macroVolumeEditCounter = 0;

function setCachedMacroVolume(
  queryClient: QueryClient,
  macroId: number,
  detailVolume?: number,
  listVolume?: number,
): void {
  if (detailVolume !== undefined) {
    queryClient.setQueryData<AudioMacro>(collectionKeys.collection('macro', macroId), (current) =>
      current ? { ...current, volume: detailVolume } : current
    );
  }
  if (listVolume !== undefined) {
    queryClient.setQueryData<AudioCollection<AudioMacro>>(collectionKeys.type('macro'), (current) =>
      current ? {
        ...current,
        items: current.items?.map((macro) => (macro.id === macroId ? { ...macro, volume: listVolume } : macro)),
      } : current
    );
  }
}

/**
 * Save a macro's volume. The macro's detail and its copy in the macro list change at once; on
 * failure its volume is restored unless a newer volume was sent since. Afterwards the macro and every
 * cached sfx collection that contains it are refreshed.
 */
export const useUpdateMacroVolume = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ macroId, volume }: { macroId: number; volume: number }) => {
      return await macroApi.updateCollection(macroId, undefined, undefined, undefined, volume);
    },
    onMutate: async ({ macroId, volume }) => {
      const edit = ++macroVolumeEditCounter;
      latestMacroVolumeEdit.set(macroId, edit);
      await queryClient.cancelQueries({ queryKey: collectionKeys.type('macro') });

      const previousDetailVolume = queryClient.getQueryData<AudioMacro>(collectionKeys.collection('macro', macroId))?.volume;
      const list = queryClient.getQueryData<AudioCollection<AudioMacro>>(collectionKeys.type('macro'));
      const previousListVolume = list?.items?.find((macro) => macro.id === macroId)?.volume;
      setCachedMacroVolume(queryClient, macroId, volume, volume);

      return { edit, previousDetailVolume, previousListVolume };
    },
    onError: (_err, { macroId }, context) => {
      if (!context || latestMacroVolumeEdit.get(macroId) !== context.edit) return;
      setCachedMacroVolume(queryClient, macroId, context.previousDetailVolume, context.previousListVolume);
    },
    onSettled: (_data, _error, { macroId }, context) => {
      if (context && latestMacroVolumeEdit.get(macroId) === context.edit) latestMacroVolumeEdit.delete(macroId);
      void invalidateMacroQueries(queryClient, macroId);
    },
  });
};

/** Save a macro's soundboard icon; null follows its name again. */
export const useUpdateMacroIcon = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ macroId, icon }: { macroId: number; icon: string | null }) =>
      macroApi.updateCollection(macroId, undefined, undefined, undefined, undefined, icon),
    onSettled: (_data, _error, { macroId }) => {
      void invalidateMacroQueries(queryClient, macroId);
    },
  });
};

export const useUpdateMacroFile = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      macroId,
      fileId,
      volume,
      delay,
      parentInfo,
    }: {
      macroId: number;
      fileId: number;
      volume: number;
      delay: number;
      parentInfo?: { type: string; id: number };
    }) => {
      void parentInfo;
      return await macroApi.updateFile(macroId, fileId, { volume, delay });
    },

    onSettled: (_data, _error, { macroId }) => {
      void invalidateMacroQueries(queryClient, macroId);
    },
  });
};

