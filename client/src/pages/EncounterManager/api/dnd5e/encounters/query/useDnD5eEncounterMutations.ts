import { useMutation, useQueryClient, type QueryFilters } from "@tanstack/react-query";
import type { DuplicateEncounterRequest } from 'shared/DTO/encounterDuplicate.js';
import type { DnD5eEncounterDetails } from 'shared/domain/encounters/dnd5e/encounter.js';
import type { CreatePayload } from 'src/pages/EncounterManager/types.js';
import DnD5eEncounterApi from '../dnd5eEncounterApi.js';
import { isCampaignStatsKey, isCampaignPartyKey, isEncounterHistoryKey } from "src/api/query/keys.js";
import { refreshAllEntityTemplates } from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import { ENCOUNTER_KEYS } from "./keys.js";
import { readAgain, refreshEncounterLists } from "src/api/query/useCampaignQueries.js";

export function useCreateDnD5eEncounter() {
  const queryClient = useQueryClient();

  return useMutation({
    // The campaign is explicit: the one the form was opened for, never whichever is selected later.
    mutationFn: ({ campaignId, encounter }: { campaignId: number; encounter: CreatePayload<DnD5eEncounterDetails> }) =>
      DnD5eEncounterApi.createEncounter(campaignId, encounter),
    // Not awaited: the caller opens the new encounter without waiting for the list.
    onSuccess: (_, { campaignId }) => { void refreshEncounterLists(queryClient, campaignId); },
  });
}

export function useDuplicateDnD5eEncounter() {
  const queryClient = useQueryClient();

  return useMutation({
    // Never queued while offline, to be sent later under another sign-in.
    networkMode: "always",
    mutationFn: ({ sourceId, ...body }: DuplicateEncounterRequest & { sourceId: number }) =>
      DnD5eEncounterApi.duplicateEncounter(sourceId, body),
    // Also after a lost reply, which only the list can answer. Not awaited, as for an ordinary creation.
    onSettled: (_id, _error, { campaignId }) => { void refreshEncounterLists(queryClient, campaignId); },
  });
}

export function useDeleteDnD5eEncounter() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, campaignId, review }: { id: number; campaignId: number; review: string }) =>
      DnD5eEncounterApi.deleteEncounter(id, campaignId, review),
    // Reconcile a lost reply too. The list may already have lost the deleted row.
    onSettled: async (deleted, _error, { id, campaignId }) => {
      const affected: QueryFilters = { predicate: ({ queryKey }) =>
        isCampaignStatsKey(queryKey, campaignId) || isEncounterHistoryKey(queryKey, campaignId) ||
        (isCampaignPartyKey(queryKey) && queryKey[3] === campaignId) };
      if (deleted) queryClient.removeQueries({ queryKey: ENCOUNTER_KEYS.stats(id) });
      else void readAgain(queryClient, { queryKey: ENCOUNTER_KEYS.stats(id) });
      await Promise.all([
        // Deleting the selected encounter also leaves the players waiting.
        refreshEncounterLists(queryClient, campaignId),
        readAgain(queryClient, affected),
        // Deleting the selected board writes the HP its PCs carried to their characters.
        refreshAllEntityTemplates(queryClient),
      ]);
    },
  });
}
