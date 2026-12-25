import { useQueryClient, useMutation, type QueryClient } from "@tanstack/react-query";
import { collectionKeys } from "./useCollectionQueries.js";
import { readFailure, requestJson } from "src/api/request.js";
import type { AudioMacroDTO, MacroWrite } from "shared/DTO/audio/collections.js";
import { pendingVolumeSaves, sfxModule } from "../../services/AudioService/playback.js";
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

/** Every write of a whole macro or its volume, to tell which are still on their way. */
const MACRO_WRITE_KEY = ["macroWrite"] as const;

/**
 * Sends the macro's waiting pad volume and resolves when no write of the macro is on its way, so a
 * read made after it sees what was last set.
 */
export async function settleMacroWrites(queryClient: QueryClient, macroId: number): Promise<void> {
  pendingVolumeSaves.flush(`macro:${macroId}`);
  const busy = () =>
    queryClient.isMutating({
      mutationKey: MACRO_WRITE_KEY,
      predicate: ({ state }) => {
        const variables = state.variables as { macroId?: number; id?: number } | undefined;
        return (variables?.macroId ?? variables?.id) === macroId;
      },
    }) > 0;
  if (!busy()) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = queryClient.getMutationCache().subscribe(() => {
      if (busy()) return;
      unsubscribe();
      resolve();
    });
  });
}

/** The server turned a write down, so nothing of it was saved. */
export class MacroRefusedError extends Error {}

async function writeError(response: Response, fallback: string): Promise<Error> {
  const { message } = await readFailure(response, fallback);
  const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
  return refused ? new MacroRefusedError(message) : new Error(message);
}

const macroVolumeWrites = new Map<number, Promise<unknown>>();

/** Writes of one macro's volume reach the server one after the other, so the last one sent stays. */
function afterMacroVolumeWrites<T>(macroId: number, write: () => Promise<T>): Promise<T> {
  const previous = macroVolumeWrites.get(macroId);
  const next = previous ? previous.then(write, write) : write();
  macroVolumeWrites.set(macroId, next);
  const forget = () => {
    if (macroVolumeWrites.get(macroId) === next) macroVolumeWrites.delete(macroId);
  };
  void next.then(forget, forget);
  return next;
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
    mutationKey: MACRO_WRITE_KEY,
    mutationFn: async ({ macroId, volume }: { macroId: number; volume: number }) => {
      return await afterMacroVolumeWrites(macroId, () =>
        macroApi.updateCollection(macroId, undefined, undefined, undefined, volume)
      );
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

/** Create a macro (no id) or save the given fields of one, with its sounds, in one request. */
export const useSaveMacro = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: MACRO_WRITE_KEY,
    mutationFn: ({ id, write }: { id?: number; write: MacroWrite }) => {
      const save = () =>
        requestJson<AudioMacroDTO>(
          id === undefined ? "/api/audio/macro" : `/api/audio/macro/${id}`,
          "The macro was not saved",
          { method: id === undefined ? "POST" : "PUT", body: JSON.stringify(write) },
          writeError
        );
      return id === undefined || write.volume === undefined ? save() : afterMacroVolumeWrites(id, save);
    },
    onSuccess: (_data, { id, write }) => {
      if (id !== undefined && write.volume !== undefined) sfxModule.setMacroVolume(id, write.volume);
    },
    // After a failure too: a lost answer may have saved.
    onSettled: (data, _error, { id }) => {
      void invalidateMacroQueries(queryClient, data?.id ?? id ?? []);
    },
  });
};
