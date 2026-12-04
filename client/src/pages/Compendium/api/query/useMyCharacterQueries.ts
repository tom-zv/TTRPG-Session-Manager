import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PlayerCharacterInput } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { MyCharacterApi } from "../myCharacterApi.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";
import { invalidatePcSheetsForEntity } from "./usePcSheet.js";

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

/**
 * The answer to a create or an edit is the new sheet: it replaces the cached one, and the list is
 * read again (a name or HP change moves its row). Waits for the list, so the caller selects a
 * character the list already holds.
 */
function useMyCharacterWrite<V>(userId: number, campaignId: number, write: (variables: V) => Promise<DnD5eEntityDetails>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: entity => {
      queryClient.setQueryData(MY_CHARACTER_KEYS.detail(userId, campaignId, entity.templateId), entity);
      invalidatePcSheetsForEntity(queryClient, entity.templateId);
      return queryClient.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.list(userId, campaignId) });
    },
  });
}

/** A new character from the on-ramp form. */
export function useCreateMyCharacter(userId: number, campaignId: number) {
  return useMyCharacterWrite(userId, campaignId, (input: PlayerCharacterInput) => MyCharacterApi.create(campaignId, input));
}

/** A sheet edit of one of the player's characters. */
export function useUpdateMyCharacter(userId: number, campaignId: number) {
  return useMyCharacterWrite(userId, campaignId, ({ id, data }: { id: number; data: UpdateEntityRequest }) =>
    MyCharacterApi.update(campaignId, id, data));
}
