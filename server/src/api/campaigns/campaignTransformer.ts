import type {
  CampaignDTO,
  CampaignInvitationDTO,
  CampaignMemberDTO,
  CampaignPartyControllerDTO,
  CampaignPartyMemberDTO,
  CurrentEncounterDTO,
  PastEncounterDTO,
} from "shared/DTO/campaigns/types.js";
import type { CampaignDB, CampaignMemberDB, CampaignPartyMemberDB, InvitationDB } from "src/api/campaigns/types.js";
import { isPlainObject } from "shared/domain/encounters/settings.js";
import type { EncounterDB } from "src/api/encounters/types.js";

const toIso = (value: string | Date): string => (value instanceof Date ? value.toISOString() : value);

export function campaignToDto(campaign: CampaignDB): CampaignDTO {
  return {
    id: campaign.id,
    name: campaign.name,
    description: campaign.description ?? "",
    driveUrl: campaign.drive_url ?? null,
    archived: campaign.archived_at !== null && campaign.archived_at !== undefined,
    ...(campaign.member_count === undefined ? {} : { memberCount: Number(campaign.member_count) }),
  };
}

export function campaignMemberToDto(member: CampaignMemberDB): CampaignMemberDTO {
  return {
    userId: member.user_id,
    username: member.username,
    addedAt: toIso(member.added_at),
  };
}

export function invitationToDto(invitation: InvitationDB): CampaignInvitationDTO {
  return { id: invitation.id, createdAt: toIso(invitation.created_at), expiresAt: toIso(invitation.expires_at) };
}

function readControllers(value: unknown): CampaignPartyControllerDTO[] {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isPlainObject)
    .map((row) => ({ userId: Number(row.userId), username: String(row.username), member: Boolean(row.member) }))
    .sort((a, b) => a.username.localeCompare(b.username));
}

export function campaignPartyMemberToDto(member: CampaignPartyMemberDB): CampaignPartyMemberDTO {
  return { entityId: member.entity_id, name: member.name, controllers: readControllers(member.controllers) };
}

/** An encounter as its campaign's players see it: no GM notes. */
export function currentEncounterToDto(encounter: EncounterDB): CurrentEncounterDTO {
  return {
    id: encounter.id,
    system: encounter.system,
    campaignId: encounter.campaign_id,
    name: encounter.name,
    description: encounter.description ?? "",
    location: encounter.location ?? "",
    difficulty: encounter.difficulty ?? "",
    status: encounter.status,
    createdAt: toIso(encounter.created_at),
  };
}

export function pastEncounterToDto(
  encounter: EncounterDB, { runId, endedAt }: Pick<PastEncounterDTO, "runId" | "endedAt">,
): PastEncounterDTO {
  return { ...currentEncounterToDto(encounter), runId, endedAt };
}
