import type {
  CampaignAutomationDTO,
  UpdateCampaignAutomationDTO,
  CampaignDTO,
  CampaignInvitationDTO,
  CampaignInvitationsResponse,
  CampaignMemberDTO,
  CampaignMembersResponse,
  CampaignPartyMemberDTO,
  CampaignPartyResponse,
  CreateCampaignDTO,
  CreatedInvitationResponse,
  CurrentEncounterDTO,
  CurrentEncounterResponse,
  EncounterHistoryResponse,
  MemberPasswordResetResponse,
  PastEncounterDTO,
  UpdateCampaignDTO,
} from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import { readFailure, requestJson } from "./request.js";

/** A failed campaign request; `status` tells a missing (or archived) campaign (404) from others. */
export class CampaignApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "CampaignApiError";
  }
}

async function campaignError(response: Response, fallback: string): Promise<CampaignApiError> {
  return new CampaignApiError((await readFailure(response, fallback)).message, response.status);
}

function request<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  return requestJson<T>(`/api/campaigns${path}`, fallback, init, campaignError);
}

/** Another sign-in replaced the session a request was made for. Repeating it here cannot help. */
export class SessionChangedError extends Error {
  constructor() {
    super("Session changed. Reload the page.");
    this.name = "SessionChangedError";
  }
}

/**
 * Runs `send` only for the session it was opened in. Another tab can replace the stored session, so
 * nothing is sent once that session is gone, and an answer or a failure that arrives later is dropped.
 */
export async function inSession<T>(sessionToken: string | null, send: () => Promise<T>): Promise<T> {
  const checkSession = () => {
    if (localStorage.getItem("sessionToken") !== sessionToken) throw new SessionChangedError();
  };
  checkSession();
  try {
    return await send();
  } finally {
    checkSession();
  }
}

function automationRequest(id: number, token: string, init: RequestInit, fallback: string) {
  return inSession(token, () => request<CampaignAutomationDTO>(`/${id}/automation`, {
    ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  }, fallback));
}

export function getCampaignAutomation(id: number, token: string, signal?: AbortSignal) {
  return automationRequest(id, token, { signal }, "Failed to load campaign defaults");
}

export function updateCampaignAutomation(input: UpdateCampaignAutomationDTO, token: string) {
  return automationRequest(input.campaignId, token,
    { method: "PATCH", body: JSON.stringify(input) }, "Failed to save campaign defaults");
}

/** Every campaign for a GM; the player's memberships otherwise. */
export async function listCampaigns(signal?: AbortSignal): Promise<CampaignDTO[]> {
  return (await request<{ campaigns: CampaignDTO[] }>("", { signal }, "Failed to load campaigns")).campaigns;
}

/** A player's campaigns to join: those they are not a member of yet. */
export async function listJoinableCampaigns(signal?: AbortSignal): Promise<CampaignDTO[]> {
  return (await request<{ campaigns: CampaignDTO[] }>("/joinable", { signal }, "Failed to load campaigns to join")).campaigns;
}

/** The signed-in player joins the campaign. */
export async function joinCampaign(id: number): Promise<CampaignDTO> {
  return (await request<{ campaign: CampaignDTO }>(`/${id}/membership`, { method: "PUT" }, "Failed to join the campaign")).campaign;
}

export async function createCampaign(input: CreateCampaignDTO): Promise<CampaignDTO> {
  return (await request<{ campaign: CampaignDTO }>("", { method: "POST", body: JSON.stringify(input) }, "Failed to create campaign")).campaign;
}

export async function updateCampaign(id: number, input: UpdateCampaignDTO): Promise<CampaignDTO> {
  return (await request<{ campaign: CampaignDTO }>(`/${id}`, { method: "PATCH", body: JSON.stringify(input) }, "Failed to update campaign")).campaign;
}

/** Archive (GM): players lose the campaign and its current encounter is cleared; the rest is kept. */
export async function archiveCampaign(id: number): Promise<CampaignDTO> {
  return (await request<{ campaign: CampaignDTO }>(`/${id}/archive`, { method: "POST" }, "Failed to archive the campaign")).campaign;
}

/** Restore (GM) with its roster, party and content, and no current encounter. */
export async function restoreCampaign(id: number): Promise<CampaignDTO> {
  return (await request<{ campaign: CampaignDTO }>(`/${id}/restore`, { method: "POST" }, "Failed to restore the campaign")).campaign;
}

export async function listCampaignMembers(id: number, signal?: AbortSignal): Promise<CampaignMemberDTO[]> {
  return (await request<CampaignMembersResponse>(`/${id}/members`, { signal }, "Failed to load players")).members;
}

export async function addCampaignMember(id: number, userId: number): Promise<CampaignMemberDTO[]> {
  return (await request<CampaignMembersResponse>(`/${id}/members/${userId}`, { method: "PUT" }, "Failed to add player")).members;
}

export async function removeCampaignMember(id: number, userId: number): Promise<void> {
  await request<void>(`/${id}/members/${userId}`, { method: "DELETE" }, "Failed to remove player");
}

/** Resets a player's password (GM) and signs them out everywhere; answers the temporary password. */
export async function resetMemberPassword(id: number, userId: number): Promise<string> {
  return (await request<MemberPasswordResetResponse>(`/${id}/members/${userId}/password-reset`, { method: "POST" }, "Failed to reset the password")).temporaryPassword;
}

/** The campaign's open invitations (GM), newest first. */
export async function listInvitations(id: number, signal?: AbortSignal): Promise<CampaignInvitationDTO[]> {
  return (await request<CampaignInvitationsResponse>(`/${id}/invitations`, { signal }, "Failed to load invitations")).invitations;
}

/** Makes an invitation (GM). Its code is in this answer only. */
export function createInvitation(id: number): Promise<CreatedInvitationResponse> {
  return request<CreatedInvitationResponse>(`/${id}/invitations`, { method: "POST" }, "Failed to make an invitation");
}

export async function revokeInvitation(id: number, invitationId: number): Promise<void> {
  await request<void>(`/${id}/invitations/${invitationId}`, { method: "DELETE" }, "Failed to revoke the invitation");
}

/** The campaign's party (GM): its player characters, each with the accounts that run it. */
export async function listCampaignParty(id: number, signal?: AbortSignal): Promise<CampaignPartyMemberDTO[]> {
  return (await request<CampaignPartyResponse>(`/${id}/party`, { signal }, "Failed to load the party")).party;
}

export async function addCampaignPartyMember(id: number, entityId: number): Promise<CampaignPartyMemberDTO[]> {
  return (await request<CampaignPartyResponse>(`/${id}/party/${entityId}`, { method: "PUT" }, "Failed to add the character")).party;
}

export async function removeCampaignPartyMember(id: number, entityId: number): Promise<void> {
  await request<void>(`/${id}/party/${entityId}`, { method: "DELETE" }, "Failed to remove the character");
}

/** The campaign's current encounter as `sessionToken` reads it, or null while its players wait. */
export async function getCurrentEncounter(id: number, sessionToken: string, signal?: AbortSignal): Promise<CurrentEncounterDTO | null> {
  const { encounter } = await inSession(sessionToken, () => request<CurrentEncounterResponse>(`/${id}/current-encounter`,
    { signal, headers: { Authorization: `Bearer ${sessionToken}` } }, "Failed to load the current encounter"));
  return encounter;
}

/**
 * The campaign's encounters whose combat has ended, latest End first, as `sessionToken`
 * reads them.
 */
export async function getEncounterHistory(id: number, sessionToken: string, signal?: AbortSignal): Promise<PastEncounterDTO[]> {
  const { encounters } = await inSession(sessionToken, () => request<EncounterHistoryResponse>(`/${id}/encounter-history`,
    { signal, headers: { Authorization: `Bearer ${sessionToken}` } }, "Failed to load past encounters"));
  return encounters;
}

export function getCampaignStats(id: number, includeRunning: boolean, signal: AbortSignal) {
  const query = includeRunning ? "?includeRunning=true" : "";
  return request<CampaignCombatStats>(`/${id}/stats${query}`, { signal }, "Failed to load campaign statistics");
}
