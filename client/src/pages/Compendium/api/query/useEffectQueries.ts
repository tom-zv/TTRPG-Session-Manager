import type { EffectChoiceInput, EffectSourceKind, EffectSuggestion } from "shared/DTO/effects/library.js";
import { useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { listEffectRows, listEffectSuggestions, listEffects, listLinkedEffects, readEffect, readEffectChoice, writeEffectChoice, writeEffect, type EffectWrite } from "../effectApi.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

export const EFFECT_KEYS = {
  all: ["compendium", "dnd5e", "effects"] as const,
  scope: (viewer: ItemViewer) => [...EFFECT_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  /** Every effect with its rules, those of spells too, for the encounter screens. */
  list: (viewer: ItemViewer) => [...EFFECT_KEYS.scope(viewer), "list"] as const,
  /** The Compendium's list. */
  rows: (viewer: ItemViewer) => [...EFFECT_KEYS.scope(viewer), "rows"] as const,
  linked: (viewer: ItemViewer, kind: EffectSourceKind, id: number) => [...EFFECT_KEYS.scope(viewer), "linked", kind, id] as const,
  detail: (viewer: ItemViewer, id: number | null) => [...EFFECT_KEYS.scope(viewer), "detail", id] as const,
};

// A previous visit may predate a revoked share or a change to source visibility.
const recheck = { refetchOnMount: "always", staleTime: 0, retry: false } as const;

// Own writes invalidate the list, so a surface that reopens often can show the last answer at once
// and refresh in the background only when the cache was invalidated or the viewer asks.
const cached = { refetchOnMount: true, staleTime: Infinity, retry: false } as const;

export const useEffects = (viewer: ItemViewer, { reuse = false, enabled = true }: { reuse?: boolean; enabled?: boolean } = {}) => useQuery({
  ...(reuse ? cached : recheck),
  enabled,
  queryKey: EFFECT_KEYS.list(viewer),
  queryFn: ({ signal }) => listEffects(viewer.campaignId, signal),
});

export const useEffectRows = (viewer: ItemViewer) => useQuery({
  ...recheck,
  queryKey: EFFECT_KEYS.rows(viewer),
  queryFn: ({ signal }) => listEffectRows(viewer.campaignId, signal),
});

export const useLinkedEffects = (viewer: ItemViewer, kind: EffectSourceKind, id: number) => useQuery({
  ...recheck,
  queryKey: EFFECT_KEYS.linked(viewer, kind, id),
  queryFn: ({ signal }) => listLinkedEffects(viewer.campaignId, kind, id, signal),
});

const LIST_READS: readonly unknown[] = ["list", "rows", "linked", "suggestions"];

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
        if (!signal.aborted) {
          await Promise.all([EFFECT_KEYS.rows(viewer), EFFECT_KEYS.list(viewer)].map(queryKey =>
            client.invalidateQueries({ queryKey })));
        }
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
    onSettled: async (_data, _error, _command, pending) => {
      pending?.finish();
      // A list read still in flight began before this write. Without cached rows, invalidation would
      // reuse that read and trust its stale answer, so cancel it and let the refetch start fresh.
      await client.cancelQueries({ queryKey: EFFECT_KEYS.all, predicate: query => LIST_READS.includes(query.queryKey[EFFECT_KEYS.all.length + 1]) });
      // A share, edit or removal may change several campaigns. Never install a write response.
      await client.invalidateQueries({ queryKey: EFFECT_KEYS.all });
    },
  });
}

export function useEffectSuggestions(viewer: ItemViewer, entityId: number | undefined, controlRevision: number | undefined, read: number | "denied" | undefined) {
  return useQuery({
    ...recheck,
    queryKey: [...EFFECT_KEYS.scope(viewer), "suggestions", entityId, controlRevision, read],
    gcTime: 0,
    enabled: typeof read === "number" && entityId !== undefined && viewer.campaignId !== null,
    queryFn: ({ signal }) => listEffectSuggestions(viewer.campaignId!, entityId!, signal),
  });
}

// One function for every render, so the combined answer changes only when a read does.
const bySheet = (reads: UseQueryResult<EffectSuggestion[]>[]) => ({
  data: reads.map(read => read.isFetchedAfterMount ? read.data : undefined),
  loading: reads.some(read => read.isFetching && !read.isFetchedAfterMount),
  failed: reads.some(read => read.isError),
});

/** The effects of several characters, in the order of `entityIds`. A sheet not read yet, or that failed, has none. */
export function useCharacterSuggestions(viewer: ItemViewer, entityIds: readonly number[]) {
  const client = useQueryClient();
  const reads = useQueries({
    queries: entityIds.map(entityId => ({
      ...recheck,
      queryKey: [...EFFECT_KEYS.scope(viewer), "suggestions", entityId],
      enabled: viewer.campaignId !== null,
      queryFn: ({ signal }: { signal: AbortSignal }) => listEffectSuggestions(viewer.campaignId!, entityId, signal),
    })),
    combine: bySheet,
  });
  return { ...reads, retry: () => client.refetchQueries({ queryKey: [...EFFECT_KEYS.scope(viewer), "suggestions"], type: "active" }) };
}

const beginChoice = overlappingWrites();

export function useEffectChoice(viewer: ItemViewer, entityId: number, id: number) {
  const client = useQueryClient();
  const queryKey = [...EFFECT_KEYS.scope(viewer), "choice", entityId, id];
  const read = useQuery({
    ...recheck, queryKey,
    enabled: viewer.campaignId !== null,
    queryFn: ({ signal }) => readEffectChoice(viewer.campaignId!, entityId, id, signal),
  });
  const write = useMutation({
    mutationFn: (input: EffectChoiceInput) => writeEffectChoice(viewer.campaignId!, entityId, id, input),
    onMutate: () => beginChoice(client, id),
    onSettled: async (_data, _error, _input, pending) => {
      pending?.finish();
      await Promise.all([queryKey, [...EFFECT_KEYS.scope(viewer), "suggestions", entityId]].map(key =>
        client.invalidateQueries({ queryKey: key })));
    },
  });
  return { read, write };
}
