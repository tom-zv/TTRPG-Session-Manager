import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PcPartyLevelGrant, PcPartyLevels } from "shared/DTO/pcSheets/types.js";
import { PcSheetApi } from "../pcSheetApi.js";
import type { ItemViewer } from "./itemKeys.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { invalidatePcSheetsForEntity } from "./usePcSheet.js";

type CampaignViewer = ItemViewer & { campaignId: number };

/** The party's levels, read again on every mount: levels change in other browsers. */
export function usePartyLevels(viewer: CampaignViewer, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: PC_SHEET_KEYS.partyLevels(viewer),
    queryFn: ({ signal }) => PcSheetApi.partyLevels(viewer.campaignId, signal),
    enabled: options.enabled ?? true,
    refetchOnMount: "always",
  });
}

/**
 * Grants the levels sent. The answer replaces the party's levels, and the granted characters'
 * sheets read again, so an open sheet offers the level up. The server grants one character at a
 * time, so a failure can follow committed grants: the party's levels and every requested sheet then
 * read again before the error settles, and a retry offers only what is still missing. The write
 * itself is never retried.
 */
export function useGrantPartyLevels(viewer: CampaignViewer) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (grant: PcPartyLevelGrant) => PcSheetApi.grantPartyLevels(viewer.campaignId, grant),
    retry: false,
    onSuccess: (answer: PcPartyLevels, grant) => {
      queryClient.setQueryData(PC_SHEET_KEYS.partyLevels(viewer), answer);
      for (const { entityId } of grant.grants) invalidatePcSheetsForEntity(queryClient, entityId);
    },
    onError: async (_error, grant) => {
      for (const { entityId } of grant.grants) invalidatePcSheetsForEntity(queryClient, entityId);
      // Cancels a read started before the write; a failed read leaves no offer to send again.
      await queryClient.invalidateQueries({ queryKey: PC_SHEET_KEYS.partyLevels(viewer), exact: true });
    },
  });
}
