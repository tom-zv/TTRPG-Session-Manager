import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PcPartyLevelGrant, PcPartyLevels } from "shared/DTO/pcSheets/types.js";
import { PcSheetApi } from "../pcSheetApi.js";
import type { ItemViewer } from "./itemKeys.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { invalidatePcSheetsForEntity } from "./usePcSheet.js";

type CampaignViewer = ItemViewer & { campaignId: number };

const partyLevelsQuery = (viewer: CampaignViewer) => ({
  queryKey: PC_SHEET_KEYS.partyLevels(viewer),
  queryFn: ({ signal }: { signal: AbortSignal }) => PcSheetApi.partyLevels(viewer.campaignId, signal),
});

/** The party's levels, read again on every mount: levels change in other browsers. */
export function usePartyLevels(viewer: CampaignViewer, options: { enabled?: boolean } = {}) {
  return useQuery({
    ...partyLevelsQuery(viewer),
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
      // A read started before the write may answer with levels it has since granted.
      await queryClient.cancelQueries({ queryKey: PC_SHEET_KEYS.partyLevels(viewer), exact: true });
      // Unlike an invalidation, a fetch also waits out a read paused offline, so the grant stays
      // pending until the current levels are known. A failed read leaves no offer to send again;
      // the grant's own error is the one reported.
      await queryClient.fetchQuery({ ...partyLevelsQuery(viewer), staleTime: 0 }).catch(() => {});
    },
  });
}
