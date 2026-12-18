import { useMemo } from "react";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";

/**
 * Resolves the effective selected entity ID from user state.
 *
 * - If the user-selected entity is still present in the list, keep it.
 * - Otherwise fall back to `preferredFallbackId` (e.g. the current-turn
 *   entity in a live encounter), then to the first entity in the list.
 * - A hidden-only turn (null) has no public fallback to inspect.
 */
export function useEntitySelection(
  orderedEntities: DnD5eEntity[],
  userSelectedId: number | undefined,
  preferredFallbackId?: number | null
): number | undefined {
  return useMemo(() => {
    const isStillPresent = orderedEntities.some(
      (entity) => entity.instanceId === userSelectedId
    );

    if (isStillPresent) {
      return userSelectedId;
    }

    if (preferredFallbackId === undefined) return orderedEntities[0]?.instanceId;
    return orderedEntities.find(entity => entity.instanceId === preferredFallbackId)?.instanceId;
  }, [orderedEntities, userSelectedId, preferredFallbackId]);
}
