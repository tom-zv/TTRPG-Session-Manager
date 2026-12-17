import { useMemo } from "react";
import { 
  DnD5eEncounter, 
  DnD5eEncounterDetails,
} from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { 
  useDnD5eEncounterSummaries,
  useDnD5eEncounterState,
  useEncounterEntityTemplates 
} from "../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";

/**
 * Compose DnD5e encounter from caches
 * Fetches and combines: encounter details, encounter state, and entity details + state
 *
 * `details`, when given, are used instead of the campaign's encounter list, which is then not read
 * (a player is never sent the campaign's prep list).
 */
export function useComposedDnD5eEncounter(encounterId: number, campaignId: number, details?: DnD5eEncounterDetails) {
  // The state is written by the encounter session; it is absent until the session has joined.
  const { data } = useDnD5eEncounterState(encounterId);
  const encounterState = data?.encounterState;
  const {
    data: encounterSummaries,
    isError: summariesError,
    isLoading: summariesLoading,
  } = useDnD5eEncounterSummaries(campaignId, { enabled: details === undefined });
  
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
  
  // Get encounter details from summaries cache
  const encounterDetails = useMemo(() => {
    return details ?? encounterSummaries?.find(e => e.id === encounterId);
  }, [details, encounterId, encounterSummaries]);
  
  // Compose full encounter from caches 
  const encounter = useMemo(() => {
    if (!encounterDetails || !encounterState || entitiesLoading) {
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

    const entities = encounterState.entityStates.map((entityState) => {
      const entityDetails = entityTemplatesById![entityState.templateId]!;

      return {
        ...entityDetails,
        ...entityState,
      } as DnD5eEntity;
    });

    // Player boards supply details. Allocate public ordinals in instance order,
    // independent of initiative, without counting hidden or waiting copies.
    if (details) {
      const copies = new Map<number, DnD5eEntity[]>();
      for (const entity of entities) {
        delete entity.privateLabel;
        // Legacy saves can only identify an exact match to the current template.
        const automatic = entity.displayNameSource === "automatic" ||
          (entity.displayNameSource === undefined && entity.displayName === `${entity.name} ${entity.copyNumber}`);
        if (entity.hidden || entity.inReserve || !automatic) continue;
        const visible = copies.get(entity.templateId) ?? [];
        visible.push(entity);
        copies.set(entity.templateId, visible);
      }
      for (const visible of copies.values()) {
        visible.sort((a, b) => a.instanceId - b.instanceId).forEach((entity, index) => {
          entity.displayName = visible.length === 1 ? entity.name : `${entity.name} ${index + 1}`;
        });
      }
    }

    // Compose full encounter object
    const { entityStates, ...stateWithoutEntityStates } = encounterState;
    void entityStates; // Acknowledge unused var
    
    return {
      ...encounterDetails,
      ...stateWithoutEntityStates,
      entities,
    } as DnD5eEncounter;
  }, [details, encounterDetails, encounterState, entitiesLoading, entityIds.length, entityTemplatesById]);
  
  return {
    encounter,
    isLoading: summariesLoading ||
      (!encounterDetails && !encounterSummaries && !summariesError) ||
      entitiesLoading ||
      (entityIds.length > 0 && !entityTemplatesById && !entityTemplatesError),
  };
}
