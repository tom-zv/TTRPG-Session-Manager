import { useDnD5eEncounterSummaries } from "../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import {
  AnySystemEncounterSummary,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";

export const useDataSummaries = (
  system: SystemType,
  campaignId: number | null
): {
  encounterSummaries: AnySystemEncounterSummary[];
} => {
  // Fetch summaries based on the selected system
  // dnd5e
  const { data: dnd5eEncounterSummaries } = useDnD5eEncounterSummaries(campaignId, {enabled: system === "dnd5e",});
  
  switch (system) {
    case "dnd5e":
      return {
        encounterSummaries: dnd5eEncounterSummaries ?? [],
      };

    default:
      return { encounterSummaries: [] };
  }
};
