import { useQuery } from "@tanstack/react-query";
import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import { requestJson } from "src/api/request.js";

export function usePrepTemplates(campaignId: number, userId: number) {
  return useQuery({
    queryKey: ["encounterPrep", userId, campaignId],
    queryFn: ({ signal }) => requestJson<EncounterPrep>(
      `/api/dnd5e/encounters/prep?campaignId=${campaignId}`, "Could not load preparation data", { signal },
    ),
    refetchOnMount: "always",
    select: data => data.templates,
  });
}
