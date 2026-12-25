import express from "express";
import campaignController from "./campaignController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

// Base route - /api/campaigns
// Every GM administers every campaign. A player lists only the active campaigns they are a member
// of, and can join any other active campaign themselves. An archived campaign answers like a missing
// one to every campaign-scoped read, join and action; GM changes to it other than restore are 409.
const router = express.Router();
router.use(userAuth());

// GET /campaigns - { campaigns: CampaignDTO[] }: every campaign for a GM, memberships for a player
router.get("/", campaignController.listCampaigns);

// GET /campaigns/joinable - { campaigns }: the campaigns a player can join (not a member of yet). Players only.
router.get("/joinable", campaignController.listJoinableCampaigns);

// PUT /campaigns/:id/membership - The signed-in player joins the campaign; { campaign }. Idempotent.
router.put("/:id/membership", campaignController.joinCampaign);

// POST /campaigns - Create (body: CreateCampaignDTO); 201 { campaign }
router.post("/", requireGm, trimBodyStrings, campaignController.createCampaign);

// PATCH /campaigns/:id - Edit (body: UpdateCampaignDTO); { campaign }
router.patch("/:id", requireGm, trimBodyStrings, campaignController.updateCampaign);

router.get("/:id/automation", requireGm, campaignController.getAutomation);
router.patch("/:id/automation", requireGm, campaignController.updateAutomation);

// POST /campaigns/:id/archive - Archive (players lose it, the current encounter is cleared, the rest
// is kept); { campaign }. Idempotent.
router.post("/:id/archive", requireGm, campaignController.archiveCampaign);

// POST /campaigns/:id/restore - Restore with roster, party and content and no current encounter;
// { campaign }. Idempotent.
router.post("/:id/restore", requireGm, campaignController.restoreCampaign);

// GET /campaigns/:id/current-encounter - What the campaign's players are shown; { encounter | null }.
// Any user who can reach the campaign (a GM, or a member).
router.get("/:id/current-encounter", campaignController.getCurrentEncounter);

// GET /campaigns/:id/encounter-history - Encounters whose combat ended, newest first; { encounters }.
// Any user who can reach the campaign.
router.get("/:id/encounter-history", campaignController.getEncounterHistory);

// GET /campaigns/:id/stats?includeRunning= - Combat statistics of encounters whose combat ended;
// CampaignCombatStats. Any user who can reach the campaign; only a GM may add running encounters.
router.get("/:id/stats", campaignController.getCombatStats);

// GET /campaigns/:id/members - The roster; { members }
router.get("/:id/members", requireGm, campaignController.listMembers);

// PUT /campaigns/:id/members/:userId - Admit a registered player; { members }. Idempotent.
router.put("/:id/members/:userId", requireGm, campaignController.addMember);

// DELETE /campaigns/:id/members/:userId - Remove a member; 204
router.delete("/:id/members/:userId", requireGm, campaignController.removeMember);

// POST /campaigns/:id/members/:userId/password-reset - Give a member a generated password and end all
// their sessions; { temporaryPassword }, in this answer only. A GM account is 403.
router.post("/:id/members/:userId/password-reset", requireGm, campaignController.resetMemberPassword);

// GET /campaigns/:id/invitations - The open invitations, without their codes; { invitations }
router.get("/:id/invitations", requireGm, campaignController.listInvitations);

// POST /campaigns/:id/invitations - Make one; 201 CreatedInvitationResponse, the only answer with the code
router.post("/:id/invitations", requireGm, campaignController.createInvitation);

// DELETE /campaigns/:id/invitations/:invitationId - Revoke an open one; 204
router.delete("/:id/invitations/:invitationId", requireGm, campaignController.revokeInvitation);

// GET /campaigns/:id/party - The party's player characters with their controllers; { party }
router.get("/:id/party", requireGm, campaignController.listParty);

// PUT /campaigns/:id/party/:entityId - Add a player character; { party }. Idempotent; a non-PC is 400.
router.put("/:id/party/:entityId", requireGm, campaignController.addPartyMember);

// DELETE /campaigns/:id/party/:entityId - Take a character out of the party; 204
router.delete("/:id/party/:entityId", requireGm, campaignController.removePartyMember);

export default router;
