import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { PlayerCharacterInput, PlayerCharacterResponse } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

// My Characters: the player characters the signed-in player runs in the campaign's party. Players
// read and edit character sheets only through these endpoints, which the server limits to exactly
// those. Their inventories use the shared inventory endpoints, which apply the same limit.

async function get(url: string, signal?: AbortSignal): Promise<Response> {
  return fetch(url, { method: "GET", headers: authenticatedJsonHeaders(), credentials: "include", signal });
}

async function failWith(response: Response, failure: string): Promise<never> {
  const error = await response.json().catch(() => ({ message: failure }));
  throw new Error(error.message || failure);
}

export const MyCharacterApi = {
  async getSummaries(campaignId: number, signal?: AbortSignal): Promise<DnD5eEntitySummary[]> {
    const response = await get(`/api/dnd5e/entities/mine?campaignId=${campaignId}`, signal);
    if (!response.ok) return failWith(response, "Failed to load your characters");
    const data = (await response.json()) as { entities: DnD5eEntitySummary[] };
    return data.entities;
  },

  /** The character sheet, or null when it is not (or no longer) one of the user's characters here. */
  async getCharacter(campaignId: number, id: number, signal?: AbortSignal): Promise<DnD5eEntityDetails | null> {
    const response = await get(`/api/dnd5e/entities/mine/${id}?campaignId=${campaignId}`, signal);
    if (response.status === 404) return null;
    if (!response.ok) return failWith(response, "Failed to load the character");
    const data = (await response.json()) as { entity: DnD5eEntityDetails };
    return data.entity;
  },

  /** A new character in the campaign's party, run by the signed-in player. */
  async create(campaignId: number, input: PlayerCharacterInput): Promise<DnD5eEntityDetails> {
    return write("POST", `/api/dnd5e/entities/mine?campaignId=${campaignId}`, input, "Failed to create the character");
  },

  /** A sheet edit of one of their characters here: the GM's update body, without settings or a role change. */
  async update(campaignId: number, id: number, data: UpdateEntityRequest): Promise<DnD5eEntityDetails> {
    return write("PUT", `/api/dnd5e/entities/mine/${id}?campaignId=${campaignId}`, { data }, "Failed to save the character");
  },
};

async function write(method: "POST" | "PUT", url: string, body: unknown, failure: string): Promise<DnD5eEntityDetails> {
  const response = await fetch(url, {
    method,
    headers: authenticatedJsonHeaders(),
    credentials: "include",
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await writeFailure(response, failure);
  const data = (await response.json()) as PlayerCharacterResponse;
  return data.entity;
}
