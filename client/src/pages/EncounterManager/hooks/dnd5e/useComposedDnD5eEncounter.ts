import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { 
  DnD5eEncounter, 
  DnD5eEncounterDetails,
} from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { disguisedDetails, needsRecordedRoles, playerIdentities, playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { effectsForPlayer } from "shared/domain/encounters/dnd5e/view.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { 
  useDnD5eEncounterSummaries,
  useDnD5eEncounterState,
  useEncounterEntityTemplates 
} from "../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { getEncounterStats } from "../../api/dnd5e/stats/encounterStatsApi.js";

/**
 * Compose DnD5e encounter from caches
 * Fetches and combines: encounter details, encounter state, and entity details + state
 *
 * The GM opens with validated details. Players receive only their current or historical board.
 */
export function useComposedDnD5eEncounter(encounterId: number, campaignId: number, isGm: boolean, details?: DnD5eEncounterDetails) {
  // The state is written by the encounter session; it is absent until the session has joined.
  const { data } = useDnD5eEncounterState(encounterId);
  const encounterState = data?.encounterState;
  const {
    data: encounterSummaries,
    isError: summariesError,
    isLoading: summariesLoading,
  } = useDnD5eEncounterSummaries(isGm && !details ? campaignId : null);
  
  // Extract entity IDs from state
  const entityIds = useMemo(() => {
    if (!encounterState) {
      return [];
    }

    return [...new Set(encounterState.entityStates.map((entityState) => entityState.templateId))]
      .sort((a, b) => a - b);
  }, [encounterState]);
  
  // Batch fetch missing entity details in a single query
  // Only fetches entities not already in cache
  const { 
    data: entityTemplatesById,
    isError: entityTemplatesError,
    isLoading: entitiesLoading,
  } = useEncounterEntityTemplates(encounterId, entityIds, { 
    enabled: !!encounterState && entityIds.length > 0
  });
  
  // An older fight kept no identities at End. Only its records can tell a player that a nickname belongs to a PC.
  const profiles = useMemo(() => new Map(entityIds.flatMap(id => {
    const template = entityTemplatesById?.[id];
    return template ? [[id, template] as const] : [];
  })), [entityIds, entityTemplatesById]);
  const userId = useAuth().currentUser?.id;
  const wantsRecords = !isGm && userId !== undefined && !!encounterState && profiles.size === entityIds.length &&
    needsRecordedRoles(encounterState, profiles);
  const { data: records, isLoading, errorUpdateCount } = useQuery({
    queryKey: ENCOUNTER_KEYS.statsForUser(encounterId, userId ?? 0, "dnd5e"),
    queryFn: ({ signal }) => getEncounterStats("dnd5e", encounterId, signal),
    enabled: wantsRecords,
    // Without them the board opens with everyone uncertain protected.
    retry: false,
  });
  // The statistics summary shares this query. Reading it again must not take the open board away.
  const recordsLoading = wantsRecords && isLoading && errorUpdateCount === 0;

  const encounterDetails = details ?? encounterSummaries?.find(row => row.id === encounterId);
  
  // Compose full encounter from caches 
  const encounter = useMemo(() => {
    if (!encounterDetails || !encounterState || entitiesLoading || recordsLoading) {
      return null;
    }

    if (entityIds.length > 0 && !entityTemplatesById) {
      return null;
    }

    const missingTemplate = encounterState.entityStates.find(
      (entityState) => !entityTemplatesById?.[entityState.templateId]
    );

    if (missingTemplate) {
      console.error(
        `Entity template not found in cache for ID: ${missingTemplate.templateId}. ` +
        `This indicates a cache synchronization issue.`
      );
      return null;
    }

    const shown = isGm ? undefined
      : playerIdentities(encounterState, profiles,
        id => records?.recordedPcs?.includes(id) ? "pc" : undefined);
    const entities = encounterState.entityStates.map((entityState): DnD5eEntity => {
      const entityDetails = entityTemplatesById![entityState.templateId]!;
      if (!shown) return { ...entityDetails, ...entityState };

      const { privateLabel, ...publicState } = entityState;
      void privateLabel; // The GM's own note about this copy.
      const { role = "npc", ...identity } = shown.get(entityState.instanceId)!;
      const { catalog, ...details } = entityDetails;
      void catalog; // GM evidence must not reach either player layout.
      return {
        ...(identity.disguised ? disguisedDetails(details, identity.name) : details),
        iconKey: playerIconKey({ identity, iconKey: details.iconKey }),
        // The role of a past fight stays too: HP visibility follows it.
        role,
        ...publicState,
        displayName: identity.name,
        identity,
      };
    });

    // Compose full encounter object
    const { entityStates, ...stateWithoutEntityStates } = encounterState;
    
    return {
      ...encounterDetails,
      ...stateWithoutEntityStates,
      ...(!isGm && encounterState.effects && {
        effects: effectsForPlayer(encounterState.effects, id => entities.find(entity => entity.instanceId === id),
          id => {
            const source = entityStates.find(entity => entity.instanceId === id);
            return source && entityTemplatesById![source.templateId]?.name;
          }),
      }),
      entities,
    } as DnD5eEncounter;
  }, [isGm, encounterDetails, encounterState, entitiesLoading, entityIds, entityTemplatesById, profiles, records, recordsLoading]);
  
  return {
    encounter,
    isLoading: (!encounterDetails && (summariesLoading || (!encounterSummaries && !summariesError))) ||
      entitiesLoading || recordsLoading ||
      (entityIds.length > 0 && !entityTemplatesById && !entityTemplatesError),
  };
}
