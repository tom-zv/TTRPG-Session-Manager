import { galleryChanged } from "../gallery/galleryChanges.js";
import { Request, Response, NextFunction } from "express";
import { CAMPAIGN_LIMITS, type CampaignAutomationDTO } from "shared/DTO/campaigns/types.js";
import { validateEncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";
import { driveFolderUrlProblem } from "shared/domain/campaigns/driveLink.js";
import { notifyCurrentEncounterChanged } from "src/socket/namespaces/encounters/encounterBroadcasts.js";
import { AuthRequest } from "src/middleware/userAuth.js";
import { campaignMemberToDto, campaignPartyMemberToDto, campaignToDto, invitationToDto } from "./campaignTransformer.js";
import { ValidationError } from "../HttpErrors.js";
import { parseId } from "../requestParams.js";
import campaignService from "./campaignService.js";
import encounterService from "../encounters/encounterService.js";
import combatStatsService from "../encounters/stats/combatStatsService.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { CampaignInvitationsResponse, CampaignListResponse, CampaignMembersResponse, CampaignPartyResponse, CampaignResponse, CreatedInvitationResponse, CurrentEncounterResponse, EncounterHistoryResponse, MemberPasswordResetResponse } from "shared/DTO/campaigns/types.js";
import { serverConfig } from "src/config/server-config.js";
import { CampaignUpdateDB } from "./types.js";

function readName(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new ValidationError("Campaign name is required");
  if (value.length > CAMPAIGN_LIMITS.name) throw new ValidationError(`Campaign name is limited to ${CAMPAIGN_LIMITS.name} characters`);
  return value;
}

function readDescription(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("Description must be text");
  if (value.length > CAMPAIGN_LIMITS.description) {
    throw new ValidationError(`Description is limited to ${CAMPAIGN_LIMITS.description} characters`);
  }
  return value;
}

/** An empty link or null clears it; anything else must be a Drive folder link, kept as entered. */
function readDriveUrl(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new ValidationError("The Drive link must be text");
  const problem = driveFolderUrlProblem(value);
  if (problem) throw new ValidationError(problem);
  return value;
}

function readBody(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (!body || typeof body !== "object") throw new ValidationError("Request body is required");
  return body as Record<string, unknown>;
}

async function getAutomation(req: Request, res: Response<CampaignAutomationDTO>, next: NextFunction) {
  try {
    res.json(await campaignService.getAutomation(parseId(req.params.id, "campaign ID")));
  } catch (error) { next(error); }
}

async function updateAutomation(req: Request, res: Response<CampaignAutomationDTO>, next: NextFunction) {
  try {
    const id = parseId(req.params.id, "campaign ID");
    const { campaignId, expectedRevision, ...patch } = readBody(req);
    if (campaignId !== id) throw new ValidationError("Campaign ID must match the requested campaign");
    if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new ValidationError("Invalid automation revision");
    }
    let settings;
    try { settings = validateEncounterSettingsPatch(patch); }
    catch (error) { throw new ValidationError((error as Error).message); }
    if (!Object.values(settings).some(group => Object.keys(group).length)) throw new ValidationError("Nothing to update");
    res.json(await campaignService.updateAutomation({ campaignId, expectedRevision, ...settings }));
  } catch (error) { next(error); }
}

async function listCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const campaigns = await campaignService.listCampaigns(user);
    res.json({ campaigns: campaigns.map(campaignToDto) });
  } catch (error) { next(error); }
}

async function listJoinableCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const campaigns = await campaignService.listJoinableCampaigns(user);
    const body: CampaignListResponse = { campaigns: campaigns.map(campaignToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function joinCampaign(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const campaign = await campaignService.joinCampaign(user, parseId(req.params.id, "campaign ID"));
    const body: CampaignResponse = { campaign: campaignToDto(campaign) };
    res.json(body);
  } catch (error) { next(error); }
}

async function createCampaign(req: Request, res: Response, next: NextFunction) {
  try {
    const { name, description, driveUrl } = readBody(req);
    const user = (req as AuthRequest).userSession!.userDb;
    const campaign = await campaignService.createCampaign(
      readName(name),
      description === undefined || description === "" ? null : readDescription(description),
      driveUrl === undefined ? null : readDriveUrl(driveUrl),
      user.id,
    );
    res.status(201).json({ campaign: campaignToDto(campaign) });
  } catch (error) { next(error); }
}

async function updateCampaign(req: Request, res: Response, next: NextFunction) {
  try {
    const id = parseId(req.params.id, "campaign ID");
    const { name, description, driveUrl } = readBody(req);
    const data: CampaignUpdateDB = {};
    if (name !== undefined) data.name = readName(name);
    if (description !== undefined) data.description = readDescription(description);
    if (driveUrl !== undefined) data.drive_url = readDriveUrl(driveUrl);
    if (Object.keys(data).length === 0) throw new ValidationError("Nothing to update");
    res.json({ campaign: campaignToDto(await campaignService.updateCampaign(id, data)) });
  } catch (error) { next(error); }
}

async function archiveCampaign(req: Request, res: Response, next: NextFunction) {
  try {
    const id = parseId(req.params.id, "campaign ID");
    const campaign = await campaignService.archiveCampaign(id);
    galleryChanged({ campaignId: id, players: "all" });
    // Watching players re-read the current encounter, which the archive refuses from now on.
    notifyCurrentEncounterChanged(id);
    const body: CampaignResponse = { campaign: campaignToDto(campaign) };
    res.json(body);
  } catch (error) { next(error); }
}

async function restoreCampaign(req: Request, res: Response, next: NextFunction) {
  try {
    const campaign = await campaignService.restoreCampaign(parseId(req.params.id, "campaign ID"));
    const body: CampaignResponse = { campaign: campaignToDto(campaign) };
    res.json(body);
  } catch (error) { next(error); }
}

async function getCurrentEncounter(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const encounter = await encounterService.getCurrentEncounter(user, parseId(req.params.id, "campaign ID"));
    const body: CurrentEncounterResponse = { encounter };
    res.json(body);
  } catch (error) { next(error); }
}

async function getEncounterHistory(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const encounters = await encounterService.getEncounterHistory(user, parseId(req.params.id, "campaign ID"));
    const body: EncounterHistoryResponse = { encounters };
    res.json(body);
  } catch (error) { next(error); }
}

/** `?includeRunning=true|false`; absent means false. */
function readIncludeRunning(value: unknown): boolean {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new ValidationError("includeRunning must be true or false");
}

async function getCombatStats(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const campaignId = parseId(req.params.id, "campaign ID");
    const body: CampaignCombatStats = await combatStatsService.getCampaignStats(user, campaignId, {
      includeRunning: readIncludeRunning(req.query.includeRunning),
    });
    res.json(body);
  } catch (error) { next(error); }
}

async function listMembers(req: Request, res: Response, next: NextFunction) {
  try {
    const members = await campaignService.listMembers(parseId(req.params.id, "campaign ID"));
    const body: CampaignMembersResponse = { members: members.map(campaignMemberToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function addMember(req: Request, res: Response, next: NextFunction) {
  try {
    const members = await campaignService.addMember(
      parseId(req.params.id, "campaign ID"),
      parseId(req.params.userId, "user ID"),
    );
    const body: CampaignMembersResponse = { members: members.map(campaignMemberToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function removeMember(req: Request, res: Response, next: NextFunction) {
  try {
    const id = parseId(req.params.id, "campaign ID");
    const userId = parseId(req.params.userId, "user ID");
    await campaignService.removeMember(id, userId);
    galleryChanged({ campaignId: id, players: [userId] });
    notifyCurrentEncounterChanged(id);
    res.status(204).end();
  } catch (error) { next(error); }
}

async function resetMemberPassword(req: Request, res: Response, next: NextFunction) {
  try {
    const temporaryPassword = await campaignService.resetMemberPassword(
      parseId(req.params.id, "campaign ID"),
      parseId(req.params.userId, "user ID"),
    );
    const body: MemberPasswordResetResponse = { temporaryPassword };
    res.json(body);
  } catch (error) { next(error); }
}

async function listInvitations(req: Request, res: Response, next: NextFunction) {
  try {
    const invitations = await campaignService.listInvitations(parseId(req.params.id, "campaign ID"));
    const body: CampaignInvitationsResponse = { invitations: invitations.map(invitationToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function createInvitation(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const { invitation, code } = await campaignService.createInvitation(parseId(req.params.id, "campaign ID"), user.id);
    const body: CreatedInvitationResponse = { invitation: invitationToDto(invitation), code, appUrl: serverConfig.appPublicUrl };
    res.status(201).json(body);
  } catch (error) { next(error); }
}

async function revokeInvitation(req: Request, res: Response, next: NextFunction) {
  try {
    await campaignService.revokeInvitation(parseId(req.params.id, "campaign ID"), parseId(req.params.invitationId, "invitation ID"));
    res.status(204).end();
  } catch (error) { next(error); }
}

async function listParty(req: Request, res: Response, next: NextFunction) {
  try {
    const party = await campaignService.listParty(parseId(req.params.id, "campaign ID"));
    const body: CampaignPartyResponse = { party: party.map(campaignPartyMemberToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function addPartyMember(req: Request, res: Response, next: NextFunction) {
  try {
    const party = await campaignService.addPartyMember(
      parseId(req.params.id, "campaign ID"),
      parseId(req.params.entityId, "character ID"),
    );
    const body: CampaignPartyResponse = { party: party.map(campaignPartyMemberToDto) };
    res.json(body);
  } catch (error) { next(error); }
}

async function removePartyMember(req: Request, res: Response, next: NextFunction) {
  try {
    await campaignService.removePartyMember(parseId(req.params.id, "campaign ID"), parseId(req.params.entityId, "character ID"));
    res.status(204).end();
  } catch (error) { next(error); }
}

export default {
  getAutomation,
  updateAutomation,
  listCampaigns,
  listJoinableCampaigns,
  joinCampaign,
  createCampaign,
  updateCampaign,
  archiveCampaign,
  restoreCampaign,
  getCurrentEncounter,
  getEncounterHistory,
  getCombatStats,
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
