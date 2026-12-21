import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { QueryClient } from "@tanstack/react-query";
import { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { DnD5eEncounter, DnD5eEncounterDetails, DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { ENCOUNTER_KEYS } from "../api/dnd5e/encounters/query/keys.js";
import { DnD5eEncounterActions } from "../services/dnd5e/DnD5eEncounterActions.js";
import { useComposedDnD5eEncounter } from "./dnd5e/useComposedDnD5eEncounter.js";
import { useGenericLiveEncounter } from "./useGenericLiveEncounter.js";
import {
  refreshDnD5eEncounterTemplates,
  refreshPcsReleasedByRequest,
  refreshReleasedPcTemplates,
} from "../services/dnd5e/entityTemplateCache.js";

export type { LiveEncounterConfig } from "./useGenericLiveEncounter.js";

async function refreshDetachedRequest(
  queryClient: QueryClient,
  before: DnD5eEncounterState | undefined,
  events: readonly DnD5eEncounterEvent[]
) {
  await Promise.all(events.map(event => refreshPcsReleasedByRequest(queryClient, before, event)));
}

/**
 * System specific encounter session hook
 */
export const useLiveEncounter = (
  system: SystemType,
  campaignId: number,
  encounterId: number,
  details?: DnD5eEncounterDetails,
  onLiveChange?: (state: DnD5eEncounterState, operation?: EncounterOperation<DnD5eEncounterEvent>) => void,
  onOwnOperation?: (operation: EncounterOperation<DnD5eEncounterEvent>, requested: readonly DnD5eEncounterEvent[],
    state: DnD5eEncounterState) => void,
) => {
  switch (system) {
    case "dnd5e":
      return useGenericLiveEncounter<
        "dnd5e",
        DnD5eEncounter,
        DnD5eEncounterState,
        DnD5eEncounterEvent,
        DnD5eEncounterActions
      >(encounterId, campaignId, {
        system: "dnd5e",
        onLiveChange,
        onOwnOperation,
        queryKeys: ENCOUNTER_KEYS,
        useComposedEncounter: useComposedDnD5eEncounter,
        createActions: DnD5eEncounterActions.create,
        refreshTemplates: refreshDnD5eEncounterTemplates,
        afterStateChange: refreshReleasedPcTemplates,
        afterDetachedRequest: refreshDetachedRequest,
      }, details);

    default:
      throw new Error(`Unsupported system type: ${system}`);
  }
};
