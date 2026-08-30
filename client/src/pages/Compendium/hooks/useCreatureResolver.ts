import { useCallback, useContext, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { ENTITY_CATALOG_KEYS } from "../api/query/entityCatalogKeys.js";
import { canReadItems } from "../api/query/itemKeys.js";
import { ReferenceVisit } from "./ReferenceVisit.js";
import type { Resolved } from "./useOptionResolver.js";
import { useItemViewer } from "./useItemViewer.js";

type CreatureRef = { name: string; source?: string };

/**
 * The creatures this viewer may see in their campaign; player characters are not link targets. A GM
 * reads the Entities list, which their own writes keep current. A player's list is read per visit
 * and dropped with the last text that needs it, so a creature hidden meanwhile never stays a link.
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

const fold = (text: string) => text.trim().toLowerCase();

/** Matches {@creature} references by name, and by source when the tag has one; several fits are no match. */
export function useCreatureResolver(enabled: boolean): (ref: CreatureRef) => Resolved<DnD5eEntitySummary> {
  const { creatures } = useCreatureList(enabled);
  const byName = useMemo(() => {
    if (!creatures) return undefined;
    const names = new Map<string, DnD5eEntitySummary[]>();
    for (const creature of creatures) {
      const key = fold(creature.name);
      const group = names.get(key);
      if (group) group.push(creature);
      else names.set(key, [creature]);
    }
    return names;
  }, [creatures]);
  return useCallback((ref: CreatureRef) => {
    if (!byName) return undefined;
    const source = fold(ref.source ?? "");
    const fits = (byName.get(fold(ref.name)) ?? []).filter(creature => !source || fold(creature.source ?? "") === source);
    return fits.length === 1 ? fits[0] : null;
  }, [byName]);
}
