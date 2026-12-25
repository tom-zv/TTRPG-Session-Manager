import { useCallback, useContext, useMemo } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ENTITY_RESOLVE_LIMIT, type EntityIdentity, type EntityRef, type EntityResolveResult } from "shared/domain/dnd5e/references.js";
import { ENTITY_LIMITS } from "shared/domain/encounters/dnd5e/entityValidation.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { ENTITY_CATALOG_KEYS } from "../api/query/entityCatalogKeys.js";
import { canReadItems, type ItemViewer } from "../api/query/itemKeys.js";
import { ReferenceVisit, type ReferenceVisitKey } from "./ReferenceVisit.js";
import type { Resolved } from "./useOptionResolver.js";
import { useItemViewer } from "./useItemViewer.js";

/**
 * The creatures this viewer may see in their campaign, for menus and dialogs that pick one; player
 * characters are not link targets. A GM
 * reads the Entities list, which their own writes keep current. A player's list is read per visit
 * and dropped with the last reader that needs it.
 */
export function useCreatureList(enabled: boolean) {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  const isGm = viewer?.isGm === true;
  const gmList = useDnD5eEntitySummaries(viewer?.campaignId ?? null, { enabled: enabled && isGm });
  const playerList = useQuery({
    queryKey: ENTITY_CATALOG_KEYS.links(viewer ?? { userId: 0, isGm: false, campaignId: null }, visit),
    queryFn: ({ signal }) => DnD5eEntityApi.getEntitySummaries(viewer?.campaignId ?? null, signal),
    staleTime: Infinity,
    gcTime: 0,
    enabled: enabled && viewer !== null && !isGm && canReadItems(viewer),
  });
  const { data, isError } = isGm ? gmList : playerList;
  const creatures = useMemo(() => data?.filter(entity => entity.role !== "pc"), [data]);
  return { creatures, isError };
}

/** One key per reference the server answers alike: it trims the parts and ignores their case. */
export const creatureRefKey = (ref: EntityRef) => [ref.name, ref.source ?? ""].map(part => part.trim().toLowerCase()).join("|");

const fitsLimits = (ref: EntityRef) => ref.name.trim() !== "" && ref.name.trim().length <= ENTITY_LIMITS.name
  && (ref.source?.trim().length ?? 0) <= ENTITY_LIMITS.source;

const resolvedData = (results: UseQueryResult<EntityResolveResult>[]) => results.map(result => result.data);

/** The distinct references of a document, in batches the server takes. One the server would refuse is left out. */
export function creatureBatches(refs: readonly EntityRef[]) {
  const unique = new Map<string, EntityRef>();
  for (const ref of refs) {
    if (!fitsLimits(ref)) continue;
    const source = ref.source?.trim();
    unique.set(creatureRefKey(ref), { name: ref.name.trim(), ...(source ? { source } : {}) });
  }
  const keys = [...unique.keys()].sort();
  return Array.from({ length: Math.ceil(keys.length / ENTITY_RESOLVE_LIMIT) }, (_, index) => {
    const batch = keys.slice(index * ENTITY_RESOLVE_LIMIT, (index + 1) * ENTITY_RESOLVE_LIMIT);
    return { keys: batch, refs: batch.map(key => unique.get(key)!) };
  });
}

/** The read of one batch, dropped with the last document that shows it. */
// The keys say which references are asked for.
// eslint-disable-next-line @tanstack/query/exhaustive-deps
export const creatureBatchQuery = (viewer: ItemViewer, visit: ReferenceVisitKey, batch: ReturnType<typeof creatureBatches>[number]) => ({
  queryKey: ENTITY_CATALOG_KEYS.resolve(viewer, visit, batch.keys),
  queryFn: ({ signal }: { signal: AbortSignal }) => DnD5eEntityApi.resolve(viewer.campaignId, batch.refs, signal),
  staleTime: Infinity,
  gcTime: 0,
});

/**
 * Looks up a document's {@creature} references together, in bounded batches, as `useOptionResolver`
 * does for options: per visit and dropped with the last document that shows them, so a creature hidden
 * meanwhile never stays a link. A GM's own writes read the answers again (see `refreshCreatureLinks`).
 */
export function useCreatureResolver(refs: readonly EntityRef[]): (ref: EntityRef) => Resolved<EntityIdentity> {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  const batches = useMemo(() => creatureBatches(refs), [refs]);

  const answers = useQueries({
    queries: viewer && canReadItems(viewer)
      ? batches.map(batch => creatureBatchQuery(viewer, visit, batch))
      : [],
    combine: resolvedData,
  });

  const resolved = useMemo(() => {
    const creatures = new Map<string, EntityIdentity | null>();
    answers.forEach((answer, index) => answer?.results.forEach((result, position) => {
      const key = batches[index]?.keys[position];
      if (key !== undefined) creatures.set(key, result.entity);
    }));
    return creatures;
  }, [answers, batches]);

  return useCallback((ref: EntityRef) => (fitsLimits(ref) ? resolved.get(creatureRefKey(ref)) : null), [resolved]);
}
