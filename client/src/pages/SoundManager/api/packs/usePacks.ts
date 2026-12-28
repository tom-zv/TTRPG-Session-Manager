import { useIsMutating, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { PACK_ROLES, type CreateAudioPack } from "shared/audio/packs.js";
import { collectionKeys, collectionListWriteKey, listQueryFn } from "../collections/useCollectionQueries.js";
import { createPack, deletePack, getPack, listPacks } from "./packApi.js";

export const packKeys = {
  all: ["audioPacks"] as const,
  list: ["audioPacks", "list"] as const,
  detail: (id: number) => ["audioPacks", id] as const,
};

export async function refreshPacks(client: QueryClient) {
  await client.cancelQueries({ queryKey: packKeys.all });
  await client.invalidateQueries({ queryKey: packKeys.all });
}

export function usePacks() {
  const client = useQueryClient();
  const list = useQuery({
    queryKey: packKeys.list,
    queryFn: ({ signal }) => listPacks(signal),
    refetchOnMount: "always",
    retry: false,
  });
  const writing = useIsMutating({ mutationKey: packKeys.all }) > 0;
  const changing = useIsMutating({ mutationKey: collectionListWriteKey }) > 0;
  const write = useMutation({
    mutationKey: packKeys.all,
    retry: false,
    mutationFn: async (input: CreateAudioPack | number) => {
      if (typeof input === "number") await deletePack(input);
      else await createPack(input);
    },
    onMutate: () => client.getQueryCache().find({ queryKey: packKeys.list }),
    onSettled: async (_, error, input, entry) => {
      // A write can finish after logout, even after a different GM has opened Packs.
      if (!entry || entry !== client.getQueryCache().find({ queryKey: packKeys.list })) return;
      if (typeof input === "number" && !error) client.removeQueries({ queryKey: packKeys.detail(input) });
      await refreshPacks(client);
    },
  });
  return { list, writing: writing || write.isPending, changing, write: write.mutateAsync };
}

export class CollectionConflict extends Error {}

/** Reconcile only lists. An observed playlist detail feeds the transport, even off screen. */
export async function resolvePack(client: QueryClient, id: number, current: () => boolean) {
  const queryKey = packKeys.detail(id);
  const changing = () => client.isMutating({ mutationKey: collectionListWriteKey }) > 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!current()) return;
    if (changing()) throw new CollectionConflict();
    // Even a pending first read must not be reused as the fresh snapshot.
    await Promise.all([queryKey, ...PACK_ROLES.map(collectionKeys.type)].map((key) =>
      client.cancelQueries({ queryKey: key, exact: true })
    ));
    if (!current()) return;
    if (changing()) throw new CollectionConflict();
    const [pack, lists] = await Promise.all([
      client.fetchQuery({ queryKey, queryFn: ({ signal }) => getPack(id, signal), staleTime: 0, retry: false }),
      Promise.all(PACK_ROLES.map((role) => client.fetchQuery({
        queryKey: collectionKeys.type(role), queryFn: listQueryFn(role), staleTime: 0, retry: false,
      }))),
    ]);
    if (!current()) return;
    if (changing()) throw new CollectionConflict();
    if (PACK_ROLES.every((role, index) => {
      const slot = pack.slots[role];
      return !slot.available || lists[index].items?.some((item) => item.id === slot.id);
    })) return pack;
  }
  throw new CollectionConflict();
}
