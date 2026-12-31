import express from "express";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import encounterController from "./encounterController.js";
import combatStatsController from "./stats/combatStatsController.js";
import historyController from "./history/historyController.js";
import prepController from "./dnd5e/prepController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";

const router = express.Router({ mergeParams: true });

// Base route - /api/:system/encounters
// Every route needs a signed-in user. Every encounter belongs to one campaign; an encounter of
// another campaign answers 404 like a missing one. Changes, the summaries and the details are GM
// only: they include unstarted encounters and GM notes. Players read encounters through
// /api/campaigns/:id/current-encounter and /encounter-history, and the board through its socket.
// The damage preview, roster armor, reactions, activity and ended stats check a player's access themselves.
router.use(userAuth());

// POST /encounters - Insert a new encounter (body: { campaignId, data })
router.post("/", requireGm, encounterController.insertEncounter);

// GET /encounters/summaries?campaignId= - Summaries of one campaign's encounters (GM)
router.get("/summaries", requireGm, encounterController.getAllEncounterSummaries);

router.get("/prep", requireGm, prepController.getPrep);

// GET /encounters/:id/details?campaignId= - One encounter of that campaign (GM)
router.get("/:id/details", requireGm, encounterController.getEncounterDetails);

router.get("/:id/lifecycle", requireGm, encounterController.getLifecycleReview);

// GET /encounters/:id/duplicate?campaignId= - EncounterDuplicateReview of an ended fight (GM). 409 for any other.
router.get("/:id/duplicate", requireGm, encounterController.getDuplicateReview);
// POST /encounters/:id/duplicate - Set its lineup up again as a new encounter (body: DuplicateEncounterRequest).
// 409 when the fight no longer matches the review.
router.post("/:id/duplicate", requireGm, encounterController.duplicateEncounter);

// GET /encounters/:id/opening-hp?campaignId= - OpeningHpReview for the encounter's Start (GM).
// 409 once combat has started.
router.get("/:id/opening-hp", requireGm, encounterController.getOpeningHp);

// GET /encounters/:id/damage-preview?campaignId=&sourceId=&targetIds= - DamagePreview for a hit on a
// running fight: a GM on any board, a player with a combatant in play on their campaign's current
// one. sourceId is an instance ID or "none"; targetIds are comma-separated. 409 once combat, the
// source or a target is no longer available.
router.get("/:id/damage-preview", encounterController.getDamagePreview);

// GET /encounters/:id/reactions?campaignId= - EncounterReactions: the named reactions of the characters whose
// sheet the viewer may read. A GM on any board, a player on their campaign's current one.
router.get("/:id/reactions", encounterController.getReactions);
router.get("/:id/roster-armor", encounterController.getRosterArmor);

// Activity follows board access, including the selected running fight for players.
// ?undone=hide leaves out undone actions and the rows of their reversals, ?undone=show keeps them. Either adds
// UndoneActions. Without it every row is listed.
router.get("/:encounterId/history", historyController.getHistory);
// Private reviews share the current run's lifetime and access checks.
router.get("/:encounterId/history/:runId/proposals", historyController.getProposals);
router.post("/:encounterId/history/:runId/proposals", trimBodyStrings, historyController.changeProposal);
// A receipt contains no targets. Both the requester and the GM who applied it may check it.
router.get("/:encounterId/history/:runId/uses/:useId", historyController.getUseReceipt);
// GET /encounters/:encounterId/history/:operationId - HistoryAction, also for an undone one (GM). 404 outside
// the current run.
router.get("/:encounterId/history/:operationId", requireGm, historyController.getAction);
// RewindPreview (GM): every action a rewind to before this one covers, or with ?kind=redo everything that was
// undone together with it.
router.get("/:encounterId/history/:operationId/rewind-preview", requireGm, historyController.previewGroup);

// GET /encounters/:encounterId/stats - EncounterCombatStats. A GM in any phase (voided events
// included); a player of the campaign only once combat has ended (403 before).
router.get("/:encounterId/stats", combatStatsController.getEncounterStats);

// PATCH /encounters/:encounterId/combat-events/:eventId - Re-attribute, void or restore an event
// (body: UpdateCombatEventRequest); CombatEventRecord.
router.patch("/:encounterId/combat-events/:eventId", requireGm, combatStatsController.updateCombatEvent);

// PUT /encounters/:id - Update an encounter
router.put("/:id", requireGm, encounterController.updateEncounter);

// DELETE /encounters/:id - Delete an encounter
router.delete("/:id", requireGm, encounterController.deleteEncounter);

// Encounter state is not served over HTTP: clients receive it when they join the encounter's
// socket room and change it through encounter requests.

export default router;
