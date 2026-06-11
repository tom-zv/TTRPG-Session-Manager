import { useQuery } from "@tanstack/react-query";
import { MyCharacterApi } from "../myCharacterApi.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";

// Refreshed on demand (when the player reopens Entities), like the rest of the app's queries.

export function useMyCharacterSummaries(userId: number, campaignId: number, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: MY_CHARACTER_KEYS.list(userId, campaignId),
    queryFn: ({ signal }) => MyCharacterApi.getSummaries(campaignId, signal),
    staleTime: Infinity,
    enabled: options.enabled ?? true,
  });
}

/**
 * null data means the character is unavailable here: missing, not a PC, not run by this user, or not
 * in this campaign's party.
 */
export function useMyCharacter(userId: number, campaignId: number, id: number | null) {
  return useQuery({
    queryKey: MY_CHARACTER_KEYS.detail(userId, campaignId, id ?? 0),
    queryFn: ({ signal }) => MyCharacterApi.getCharacter(campaignId, id ?? 0, signal),
    staleTime: Infinity,
    enabled: id !== null,
  });
}
