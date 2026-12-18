import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { listEffectSuggestions, listEffects, readEffect, writeEffect, type EffectWrite } from "../effectApi.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

export const EFFECT_KEYS = {
  all: ["compendium", "dnd5e", "effects"] as const,
  scope: (viewer: ItemViewer) => [...EFFECT_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  list: (viewer: ItemViewer) => [...EFFECT_KEYS.scope(viewer), "list"] as const,
  detail: (viewer: ItemViewer, id: number | null) => [...EFFECT_KEYS.scope(viewer), "detail", id] as const,
};

// A previous visit may predate a revoked share or a change to source visibility.
const recheck = { refetchOnMount: "always", staleTime: 0, retry: false } as const;

export const useEffects = (viewer: ItemViewer) => useQuery({
  ...recheck,
  queryKey: EFFECT_KEYS.list(viewer),
  queryFn: ({ signal }) => listEffects(viewer.campaignId, signal),
});

export function useEffectDetail(viewer: ItemViewer, id: number | null) {
  const client = useQueryClient();
  return useQuery({
    ...recheck,
    queryKey: EFFECT_KEYS.detail(viewer, id),
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      try {
        return await readEffect(viewer.campaignId, id!, signal);
      } catch (error) {
        // A revoked share can still be in the mounted list. Refresh before offering Back.
        if (!signal.aborted) await client.invalidateQueries({ queryKey: EFFECT_KEYS.list(viewer) });
        throw error;
      }
    },
  });
}

const beginWrite = overlappingWrites();

export function useEffectWrite(viewer: ItemViewer) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (command: EffectWrite) => writeEffect(viewer.campaignId, command),
    onMutate: command => command.action === "create" ? undefined : beginWrite(client, command.id),
    onSettled: (_data, _error, _command, pending) => {
      pending?.finish();
      // A share, edit or removal may change several campaigns. Never install a write response.
      return client.invalidateQueries({ queryKey: EFFECT_KEYS.all });
    },
  });
}

export function useEffectSuggestions(viewer: ItemViewer, entityId: number | undefined, controlRevision?: number) {
  return useQuery({
    ...recheck,
    queryKey: [...EFFECT_KEYS.scope(viewer), "suggestions", entityId, controlRevision],
    enabled: entityId !== undefined && viewer.campaignId !== null,
    queryFn: ({ signal }) => listEffectSuggestions(viewer.campaignId!, entityId!, signal),
  });
}
