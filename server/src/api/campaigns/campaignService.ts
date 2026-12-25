import { corePool, withTransaction, type SqlExecutor } from "src/db.js";
import type { CampaignAutomationDTO, UpdateCampaignAutomationDTO } from "shared/DTO/campaigns/types.js";
import { resolveCampaignSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { releaseCurrentEncounter } from "src/services/encounters/encounterSystems.js";
import { notifyPcSheetCampaignChanged, notifyPcSheetChanged } from "src/api/pcSheets/pcSheetChanges.js";
import campaignModel from "./campaignModel.js";
import { lockCampaignAndCurrentEncounter } from "./currentEncounterModel.js";
import invitationModel from "./invitationModel.js";
import { newInvitationCode } from "../auth/invitations.js";
import authService from "../auth/authService.js";
import userModel from "../users/userModel.js";
import type { UserDB } from "../users/types.js";
import { CampaignDB, CampaignMemberDB, CampaignPartyMemberDB, CampaignUpdateDB, InvitationDB } from "./types.js";
import { ConflictError, NotFoundError, ValidationError } from "../HttpErrors.js";

const CAMPAIGN_NOT_FOUND = "Campaign not found";
const GM_NOT_MEMBER = "GMs have access to every campaign; only players are added";
const CAMPAIGN_ARCHIVED = "This campaign is archived. Restore it first.";

/** The campaign, archived or not. GM administration reads it this way. */
async function requireCampaign(id: number): Promise<CampaignDB> {
  const campaign = await campaignModel.getCampaignById(id);
  if (!campaign) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  return campaign;
}

/** For GM changes to a campaign: an archived one can only be restored. */
async function requireActiveCampaign(id: number): Promise<CampaignDB> {
  const campaign = await requireCampaign(id);
  if (campaign.archived_at !== null) throw new ConflictError(CAMPAIGN_ARCHIVED);
  return campaign;
}

/**
 * The campaign access check of every campaign-scoped read and write: a GM reaches any active
 * campaign, a player only an active one they are a member of. Membership and the archived state are
 * read on each request, so a roster change or an archive applies to the next one. A campaign the
 * user cannot reach, archived ones included, answers like a missing one.
 */
async function assertCampaignAccess(user: Pick<UserDB, "id" | "is_gm">, campaignId: number): Promise<void> {
  let allowed: boolean;
  if (user.is_gm) {
    const campaign = await campaignModel.getCampaignById(campaignId);
    allowed = campaign !== null && campaign.archived_at === null;
  } else {
    allowed = await campaignModel.isActiveMember(campaignId, user.id);
  }
  if (!allowed) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
}

// The JSON column stores flat leaves alongside the original six booleans.
function automationDto(campaignId: number, revision: number, stored: Record<string, unknown>): CampaignAutomationDTO {
  const settings = resolveCampaignSettings({ automation: stored, visibility: { monsterHp: stored.monsterHp } });
  return { campaignId, revision, ...settings };
}

async function getAutomation(campaignId: number, lockWith?: SqlExecutor): Promise<CampaignAutomationDTO> {
  const row = await campaignModel.getAutomation(lockWith ?? corePool, campaignId, lockWith !== undefined);
  if (!row || row.archived) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  return automationDto(campaignId, row.revision, row.automation);
}

async function updateAutomation({ campaignId, expectedRevision, automation, visibility }: UpdateCampaignAutomationDTO): Promise<CampaignAutomationDTO> {
  return withTransaction(corePool, async db => {
    const current = await campaignModel.getAutomation(db, campaignId, true);
    if (!current) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
    if (current.archived) throw new ConflictError(CAMPAIGN_ARCHIVED);
    if (current.revision !== expectedRevision) throw new ConflictError("Campaign automation changed. Reload and try again.");
    const merged = { ...current.automation, ...automation, ...visibility };
    const revision = current.revision + 1;
    await campaignModel.saveAutomation(db, campaignId, revision, merged);
    return automationDto(campaignId, revision, merged);
  }, "READ COMMITTED");
}

/** GMs: every campaign, archived ones included. Players: their active memberships. */
async function listCampaigns(user: Pick<UserDB, "id" | "is_gm">): Promise<CampaignDB[]> {
  return user.is_gm ? campaignModel.getAllCampaigns() : campaignModel.getCampaignsForMember(user.id);
}

/**
 * Players choose their own campaigns: any active campaign they are not a member of yet can be
 * joined without a GM's approval. GMs already reach every campaign.
 */
async function listJoinableCampaigns(user: Pick<UserDB, "id" | "is_gm">): Promise<CampaignDB[]> {
  if (user.is_gm) throw new ValidationError(GM_NOT_MEMBER);
  // A campaign's Drive link is for its members only.
  return (await campaignModel.getCampaignsNotJoinedBy(user.id)).map((campaign) => ({ ...campaign, drive_url: null }));
}

/** The player joins an active campaign themselves. Joining again changes nothing. */
async function joinCampaign(user: Pick<UserDB, "id" | "is_gm">, campaignId: number): Promise<CampaignDB> {
  if (user.is_gm) throw new ValidationError(GM_NOT_MEMBER);
  const campaign = await requireCampaign(campaignId);
  if (campaign.archived_at !== null) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  await campaignModel.addMember(campaignId, user.id);
  // Roster sizes are for GMs.
  return { ...campaign, member_count: undefined };
}

async function createCampaign(name: string, description: string | null, driveUrl: string | null, createdBy: number): Promise<CampaignDB> {
  const id = await campaignModel.insertCampaign(name, description, driveUrl, createdBy);
  return requireCampaign(id);
}

async function updateCampaign(id: number, data: CampaignUpdateDB): Promise<CampaignDB> {
  await requireActiveCampaign(id);
  if (!(await campaignModel.updateCampaign(id, data))) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  return requireCampaign(id);
}

/**
 * Archive the campaign: its players lose it on their next request or join, and its current
 * encounter is cleared. Everything else is kept for a restore. Archiving again changes nothing.
 */
async function archiveCampaign(id: number): Promise<CampaignDB> {
  const { found, afterCommit } = await withTransaction(corePool, async db => {
    const { selected } = await lockCampaignAndCurrentEncounter(db, id);
    const afterCommit = selected === null ? undefined : await releaseCurrentEncounter(db, selected);
    const found = await campaignModel.archiveCampaign(id, db);
    return { found, afterCommit };
  }, "READ COMMITTED");

  afterCommit?.();
  if (!found) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  notifyPcSheetCampaignChanged(id);
  return requireCampaign(id);
}

/** Restore the campaign with its roster, party and content, and nothing current until a Start. */
async function restoreCampaign(id: number): Promise<CampaignDB> {
  if (!(await campaignModel.restoreCampaign(id))) throw new NotFoundError(CAMPAIGN_NOT_FOUND);
  return requireCampaign(id);
}

async function listMembers(campaignId: number): Promise<CampaignMemberDB[]> {
  await requireCampaign(campaignId);
  return campaignModel.getMembers(campaignId);
}

/** Admit a registered player. GM accounts already reach every campaign and are not members. */
async function addMember(campaignId: number, userId: number): Promise<CampaignMemberDB[]> {
  await requireActiveCampaign(campaignId);
  const user = await userModel.getUserById(userId);
  if (!user) throw new NotFoundError("User not found");
  if (user.is_gm) throw new ValidationError(GM_NOT_MEMBER);
  await campaignModel.addMember(campaignId, userId);
  return campaignModel.getMembers(campaignId);
}

async function removeMember(campaignId: number, userId: number): Promise<void> {
  await requireActiveCampaign(campaignId);
  if (!(await campaignModel.removeMember(campaignId, userId))) throw new NotFoundError("Member not found");
  notifyPcSheetCampaignChanged(campaignId, userId);
}

/** Replace a member's password with a generated one, returned only here. Their sessions end. */
async function resetMemberPassword(campaignId: number, userId: number): Promise<string> {
  await requireActiveCampaign(campaignId);
  if (!(await campaignModel.isActiveMember(campaignId, userId))) throw new NotFoundError("Member not found");
  return authService.resetPlayerPassword(userId);
}

async function listInvitations(campaignId: number): Promise<InvitationDB[]> {
  await requireCampaign(campaignId);
  return invitationModel.getOpen(campaignId);
}

/** A new invitation and its code, returned only here: the table keeps a hash of it. */
async function createInvitation(campaignId: number, createdBy: number): Promise<{ invitation: InvitationDB; code: string }> {
  await requireActiveCampaign(campaignId);
  const { code, hash } = newInvitationCode();
  return { invitation: await invitationModel.insert(campaignId, hash, createdBy), code };
}

async function revokeInvitation(campaignId: number, id: number): Promise<void> {
  await requireActiveCampaign(campaignId);
  if (!(await invitationModel.removeOpen(campaignId, id))) throw new NotFoundError("This invitation is no longer open");
}

async function listParty(campaignId: number): Promise<CampaignPartyMemberDB[]> {
  await requireCampaign(campaignId);
  return campaignModel.getParty(campaignId);
}

/**
 * Put a player character in the party. Nothing else changes: the roster and the character's
 * controllers are managed on their own.
 */
async function addPartyMember(campaignId: number, entityId: number): Promise<CampaignPartyMemberDB[]> {
  await requireActiveCampaign(campaignId);
  const role = await campaignModel.getEntityRole(entityId);
  if (role === null) throw new NotFoundError("Character not found");
  if (role !== "pc") throw new ValidationError("Only player characters join a party");
  await campaignModel.addPartyMember(campaignId, entityId);
  notifyPcSheetChanged(entityId);
  return campaignModel.getParty(campaignId);
}

async function removePartyMember(campaignId: number, entityId: number): Promise<void> {
  await requireActiveCampaign(campaignId);
  if (!(await campaignModel.removePartyMember(campaignId, entityId))) throw new NotFoundError("Character not in the party");
  notifyPcSheetChanged(entityId);
}

export default {
  getAutomation,
  updateAutomation,
  assertCampaignAccess,
  listCampaigns,
  listJoinableCampaigns,
  joinCampaign,
  createCampaign,
  updateCampaign,
  archiveCampaign,
  restoreCampaign,
  listMembers,
  addMember,
  removeMember,
  resetMemberPassword,
  listInvitations,
  createInvitation,
  revokeInvitation,
  listParty,
  addPartyMember,
  removePartyMember,
};
