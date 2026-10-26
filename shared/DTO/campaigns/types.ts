import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { DRIVE_URL_MAX_LENGTH } from "shared/domain/campaigns/driveLink.js";

/**
 * Campaigns: one table of players each. The GM role is installation-wide, so every GM sees and
 * administers every campaign. A player sees only the campaigns they are a member of, and joins
 * others themselves (`GET /api/campaigns/joinable`, `PUT /api/campaigns/:id/membership`).
 *
 * A GM archives a campaign (`POST /api/campaigns/:id/archive`) and restores it
 * (`POST /api/campaigns/:id/restore`). Archiving keeps the roster, party, encounters, Compendium
 * choices and Drive link, and clears the current encounter. While archived, players neither list
 * nor join it and every campaign-scoped read, join and action answers like a missing campaign; GMs
 * still list it and can only restore it.
 */

/** A campaign as `GET /api/campaigns` lists it. `memberCount` is sent to GMs only. */
export interface CampaignDTO {
  id: number;
  name: string;
  description: string;
  /** The shared Google Drive folder link, or null when none is set. */
  driveUrl: string | null;
  /** Only a GM's list contains archived campaigns. */
  archived: boolean;
  memberCount?: number;
}

/** `GET /api/campaigns` and, for a player, `GET /api/campaigns/joinable`. */
export interface CampaignListResponse {
  campaigns: CampaignDTO[];
}

/** Create, edit and, for a player, `PUT /api/campaigns/:id/membership` (join). */
export interface CampaignResponse {
  campaign: CampaignDTO;
}

/** `POST /api/campaigns` body (GM). */
export interface CreateCampaignDTO {
  name: string;
  description?: string;
  /** A Drive folder link (`driveFolderUrlProblem`); empty or null for none. */
  driveUrl?: string | null;
}

/** `PATCH /api/campaigns/:id` body (GM); at least one field. An empty or null `driveUrl` clears it. */
export interface UpdateCampaignDTO {
  name?: string;
  description?: string;
  driveUrl?: string | null;
}

/** One roster row: a registered player admitted to the campaign. */
export interface CampaignMemberDTO {
  userId: number;
  username: string;
  addedAt: string;
}

export interface CampaignMembersResponse {
  members: CampaignMemberDTO[];
}

/** An account that runs a party character, and whether it is on this campaign's roster. */
export interface CampaignPartyControllerDTO {
  userId: number;
  username: string;
  /** False when the account runs the character but is not a member, so it cannot open it here. */
  member: boolean;
}

/**
 * One player character in the campaign's party (`GET /api/campaigns/:id/party`, GM). The party is
 * separate from the roster; the character's controllers decide who runs it.
 */
export interface CampaignPartyMemberDTO {
  entityId: number;
  name: string;
  /** By username. Empty when nobody runs the character yet. */
  controllers: CampaignPartyControllerDTO[];
}

export interface CampaignPartyResponse {
  party: CampaignPartyMemberDTO[];
}

export const CAMPAIGN_LIMITS = {
  name: 128,
  description: 2000,
  driveUrl: DRIVE_URL_MAX_LENGTH,
} as const;

/**
 * What a campaign's players are shown: the encounter whose combat the GM last started there, until
 * the next start replaces it or a reset or deletion of that encounter clears it. Ending combat keeps
 * it. GM notes are left out.
 */
export interface CurrentEncounterDTO {
  id: number;
  system: SystemType;
  campaignId: number;
  name: string;
  description: string;
  location: string;
  difficulty: string;
  status: "planned" | "active" | "completed";
  createdAt: string;
}

/**
 * `GET /api/campaigns/:id/encounter-history`: the campaign's encounters whose combat has ended (the
 * stored phase decides, not `status`), most recently changed first. Players open them read-only.
 */
export interface EncounterHistoryResponse {
  encounters: CurrentEncounterDTO[];
}

/** `GET /api/campaigns/:id/current-encounter`; `encounter` is null while the players wait. */
export interface CurrentEncounterResponse {
  encounter: CurrentEncounterDTO | null;
}
