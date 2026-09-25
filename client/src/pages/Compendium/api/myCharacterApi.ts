import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { PlayerCharacterInput, PlayerCharacterResponse } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { readFailure, requestJson, send } from "src/api/request.js";
import { writeFailure } from "src/api/writeFailure.js";

// My Characters: the player characters the signed-in player runs in the campaign's party. Players
// read and edit character sheets only through these endpoints, which the server limits to exactly
// those. Their inventories use the shared inventory endpoints, which apply the same limit.

export const MyCharacterApi = {
  async getSummaries(campaignId: number, signal?: AbortSignal): Promise<DnD5eEntitySummary[]> {
    const data = await requestJson<{ entities: DnD5eEntitySummary[] }>(
      `/api/dnd5e/entities/mine?campaignId=${campaignId}`, "Failed to load your characters", { signal },
    );
    return data.entities;
  },

  /** The character sheet, or null when it is not (or no longer) one of the user's characters here. */
  async getCharacter(campaignId: number, id: number, signal?: AbortSignal): Promise<DnD5eEntityDetails | null> {
    const response = await send(`/api/dnd5e/entities/mine/${id}?campaignId=${campaignId}`, { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error((await readFailure(response, "Failed to load the character")).message);
    const data = (await response.json()) as { entity: DnD5eEntityDetails };
    return data.entity;
  },

  /** A new character in the campaign's party, run by the signed-in player. */
  async create(campaignId: number, input: PlayerCharacterInput): Promise<DnD5eEntityDetails> {
    const data = await requestJson<PlayerCharacterResponse>(
      `/api/dnd5e/entities/mine?campaignId=${campaignId}`, "Failed to create the character",
      { method: "POST", body: JSON.stringify(input) }, writeFailure,
    );
    return data.entity;
  },
};
