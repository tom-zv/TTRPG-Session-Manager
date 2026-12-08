import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateCampaignDTO, UpdateCampaignDTO } from "shared/DTO/campaigns/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import {
  CampaignApiError,
  addCampaignMember,
  archiveCampaign,
  addCampaignPartyMember,
  createCampaign,
  getCurrentEncounter,
  getEncounterHistory,
  joinCampaign,
  listCampaignMembers,
  listCampaignParty,
  listCampaigns,
  listJoinableCampaigns,
  removeCampaignMember,
  removeCampaignPartyMember,
  restoreCampaign,
  updateCampaign,
} from "../campaignsApi.js";
import { refreshAllEntityTemplates } from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import { CAMPAIGN_KEYS } from "./keys.js";

/** The campaigns this account can open. Read again on each mount: a GM may change a roster elsewhere. */
export function useCampaigns() {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.list(userId ?? 0),
    queryFn: ({ signal }) => listCampaigns(signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/** A player's campaigns to join. Read again whenever it is shown: a GM may create one meanwhile. */
export function useJoinableCampaigns(enabled = true) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.joinable(userId ?? 0),
    queryFn: ({ signal }) => listJoinableCampaigns(signal),
    enabled: userId !== undefined && enabled,
    refetchOnMount: "always",
  });
}

/**
 * The player joins a campaign. Resolves once the account's campaign list has been read again, so
 * the joined campaign can be selected straight away.
 */
export function useJoinCampaign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (campaignId: number) => joinCampaign(campaignId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CAMPAIGN_KEYS.all }),
  });
}

export function useCampaignMembers(campaignId: number) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.members(userId ?? 0, campaignId),
    queryFn: ({ signal }) => listCampaignMembers(campaignId, signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/**
 * The campaign's party (GM). The Campaigns page and encounter prep refresh on mount. Party changes
 * from any GM screen in this tab refresh their shared answer.
 */
export function useCampaignParty(campaignId: number | null, options: { enabled?: boolean; refetchOnMount?: boolean } = {}) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.party(userId ?? 0, campaignId ?? 0),
    queryFn: ({ signal }) => listCampaignParty(campaignId!, signal),
    enabled: userId !== undefined && campaignId !== null && (options.enabled ?? true),
    // Otherwise a mount reads again only after an invalidation.
    refetchOnMount: options.refetchOnMount ? "always" : true,
  });
}

/**
 * The encounter the campaign's players are shown. The stored selection is the only answer: change
 * signals and reconnects invalidate this key (`useCurrentEncounterWatch`) and never carry a value.
 * Keyed by account and campaign, so an answer for one campaign is never drawn for another.
 */
export function useCurrentEncounter(campaignId: number | null) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.currentEncounter(userId ?? 0, campaignId ?? 0),
    queryFn: async ({ signal, client }) => {
      try {
        return await getCurrentEncounter(campaignId!, signal);
      } catch (error) {
        // The campaign was archived or this player left its roster: read the campaign list again,
        // so the selection falls back as on the next load.
        if (error instanceof CampaignApiError && error.status === 404 && userId !== undefined) {
          void client.invalidateQueries({ queryKey: CAMPAIGN_KEYS.list(userId), exact: true });
        }
        throw error;
      }
    },
    enabled: userId !== undefined && campaignId !== null,
    refetchOnMount: "always",
  });
}

/**
 * The campaign's past fights (ended combat), newest first. Read on every mount and invalidated by
 * change signals and by phase changes on a board of this campaign.
 */
export function useEncounterHistory(campaignId: number) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.encounterHistory(userId ?? 0, campaignId),
    queryFn: ({ signal }) => getEncounterHistory(campaignId, signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/** Every campaign change can alter lists, names and member counts. */
function useInvalidateCampaigns() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: CAMPAIGN_KEYS.all });
}

export function useCreateCampaign() {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (input: CreateCampaignDTO) => createCampaign(input), onSuccess: invalidate });
}

export function useUpdateCampaign(campaignId: number) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (input: UpdateCampaignDTO) => updateCampaign(campaignId, input), onSuccess: invalidate });
}

export function useArchiveCampaign(campaignId: number) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCampaigns();
  return useMutation({
    mutationFn: () => archiveCampaign(campaignId),
    // Archiving finalizes the selected board, which writes the HP its PCs carried to their characters.
    // The archived campaign's own lists are closed now, so they are only marked stale.
    onSuccess: () => Promise.all([invalidate(), refreshAllEntityTemplates(queryClient, campaignId)]),
  });
}

export function useRestoreCampaign(campaignId: number) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: () => restoreCampaign(campaignId), onSuccess: invalidate });
}

export function useAddCampaignMember(campaignId: number) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (userId: number) => addCampaignMember(campaignId, userId), onSuccess: invalidate });
}

export function useRemoveCampaignMember(campaignId: number) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (userId: number) => removeCampaignMember(campaignId, userId), onSuccess: invalidate });
}

function useRefreshCampaignParty(campaignId: number) {
  const queryClient = useQueryClient();
  const userId = useAuth().currentUser?.id;
  return async () => {
    if (userId === undefined) return;
    const filter = { queryKey: CAMPAIGN_KEYS.party(userId, campaignId), exact: true };
    // A mutation response or a GET started before this write can contain older membership.
    await queryClient.cancelQueries(filter);
    await queryClient.invalidateQueries(filter);
  };
}

export function useAddCampaignPartyMember(campaignId: number) {
  return useMutation({
    mutationFn: (entityId: number) => addCampaignPartyMember(campaignId, entityId),
    onSuccess: useRefreshCampaignParty(campaignId),
  });
}

export function useRemoveCampaignPartyMember(campaignId: number) {
  return useMutation({
    mutationFn: (entityId: number) => removeCampaignPartyMember(campaignId, entityId),
    onSuccess: useRefreshCampaignParty(campaignId),
  });
}
