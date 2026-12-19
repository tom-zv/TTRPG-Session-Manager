import { useQuery } from "@tanstack/react-query";
import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import { requestJson } from "src/api/request.js";

export const PREP_KEYS = {
  /** Prefix of every account's and campaign's prep data. */
  all: ["encounterPrep"] as const,
  campaign: (userId: number, campaignId: number) => [...PREP_KEYS.all, userId, campaignId] as const,
};

export function usePrepTemplates(campaignId: number, userId: number) {
  return useQuery({
    queryKey: PREP_KEYS.campaign(userId, campaignId),
    queryFn: ({ signal }) => requestJson<EncounterPrep>(
      `/api/dnd5e/encounters/prep?campaignId=${campaignId}`, "Could not load preparation data", { signal },
    ),
    refetchOnMount: "always",
    select: data => data.templates,
  });
}
