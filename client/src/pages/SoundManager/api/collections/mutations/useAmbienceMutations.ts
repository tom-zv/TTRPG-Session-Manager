import { useCallback } from "react";
import { useQueryClient, useMutation, type QueryClient } from "@tanstack/react-query";
import { collectionKeys, collectionListWriteKey } from "../useCollectionQueries.js";
import { ambienceApi } from "../collectionApi.js";
import { AudioCollection, AudioFile, AudioItem, isAudioFile } from "../../../types/AudioItem.js";

export type SetAmbienceFileActiveVars = {
  collectionId: number;
  file: AudioFile;
  active: boolean;
};

type PendingActivation = { latest: SetAmbienceFileActiveVars; confirmed: boolean };
const pendingActivations = new WeakMap<QueryClient, Map<string, PendingActivation>>();
const membershipKey = (collectionId: number, fileId: number) => `${collectionId}:${fileId}`;

/** Drop queued edits and prevent in-flight edits from reconciling after teardown. */
export function cancelPendingAmbienceActivations(queryClient: QueryClient): void {
  pendingActivations.get(queryClient)?.clear();
  pendingActivations.delete(queryClient);
}

const findFile = (items: AudioItem[] | undefined, fileId: number): AudioFile | undefined =>
  items?.find((item): item is AudioFile => isAudioFile(item) && item.id === fileId);

/** Read the pending flag first, then the cached detail or list copy. */
export function getCachedAmbienceActive(
  queryClient: QueryClient,
  collectionId: number,
  fileId: number
): boolean | undefined {
  const pending = pendingActivations.get(queryClient)?.get(membershipKey(collectionId, fileId));
  if (pending) return pending.latest.active;
  const detail = queryClient.getQueryData<AudioCollection>(collectionKeys.collection("ambience", collectionId));
  const fromDetail = findFile(detail?.items, fileId);
  if (fromDetail) return !!fromDetail.active;
  const list = queryClient.getQueryData<AudioCollection<AudioCollection>>(collectionKeys.type("ambience"));
  const fromList = findFile(list?.items?.find((collection) => collection.id === collectionId)?.items, fileId);
  return fromList ? !!fromList.active : undefined;
}

const withActive = (collection: AudioCollection, fileId: number, active: boolean): AudioCollection => ({
  ...collection,
  items: collection.items?.map((item) => (isAudioFile(item) && item.id === fileId ? { ...item, active } : item)),
});

/** Write the flag into both cached copies of the collection. */
function setCachedAmbienceActive(queryClient: QueryClient, collectionId: number, fileId: number, active: boolean): void {
  queryClient.setQueryData<AudioCollection>(collectionKeys.collection("ambience", collectionId), (detail) =>
    detail ? withActive(detail, fileId, active) : detail
  );
  queryClient.setQueryData<AudioCollection<AudioCollection>>(collectionKeys.type("ambience"), (list) =>
    list
      ? {
          ...list,
          items: list.items?.map((collection) =>
            collection.id === collectionId ? withActive(collection, fileId, active) : collection
          ),
        }
      : list
  );
}

/**
 * Update both cached copies on each click. Send one request per membership at a time and keep the
 * latest intent while a request is in flight. If saving that intent fails, restore the last
 * confirmed flag in the cache and notify playback through `onReverted`.
 */
export const useSetAmbienceFileActive = (options: {
  onReverted?: (vars: SetAmbienceFileActiveVars, active: boolean) => void;
} = {}) => {
  const queryClient = useQueryClient();
  const { onReverted } = options;

  const { mutate } = useMutation({
    mutationKey: collectionListWriteKey,
    mutationFn: async (write: PendingActivation) => {
      const key = membershipKey(write.latest.collectionId, write.latest.file.id);
      const writes = pendingActivations.get(queryClient);
      if (!writes) return;

      try {
        while (writes.get(key) === write) {
          const edit = write.latest;
          try {
            await ambienceApi.updateFile(edit.collectionId, edit.file.id, { active: edit.active });
            write.confirmed = edit.active;
          } catch (error) {
            if (writes.get(key) !== write) return;
            if (write.latest !== edit) continue;
            setCachedAmbienceActive(queryClient, edit.collectionId, edit.file.id, write.confirmed);
            onReverted?.(edit, write.confirmed);
            throw error;
          }
          if (writes.get(key) === write && write.latest === edit) {
            setCachedAmbienceActive(queryClient, edit.collectionId, edit.file.id, edit.active);
            return;
          }
        }
      } finally {
        if (writes.get(key) === write) {
          writes.delete(key);
          if (writes.size === 0) void queryClient.invalidateQueries({ queryKey: collectionKeys.type("ambience") });
        }
      }
    },
  });

  return useCallback(
    (vars: SetAmbienceFileActiveVars) => {
      const { collectionId, file, active } = vars;
      const key = membershipKey(collectionId, file.id);
      const writes = pendingActivations.get(queryClient) ?? new Map<string, PendingActivation>();
      pendingActivations.set(queryClient, writes);
      const pending = writes.get(key);
      const write = pending ?? {
        latest: vars,
        confirmed: getCachedAmbienceActive(queryClient, collectionId, file.id) ?? !active,
      };
      write.latest = vars;
      writes.set(key, write);

      void queryClient.cancelQueries({ queryKey: collectionKeys.type("ambience") });
      setCachedAmbienceActive(queryClient, collectionId, file.id, active);
      if (!pending) mutate(write);
    },
    [queryClient, mutate]
  );
};
