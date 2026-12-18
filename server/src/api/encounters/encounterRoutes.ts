import express from "express";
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
router.use(userAuth());

// POST /encounters - Insert a new encounter (body: { campaignId, data })
router.post("/", requireGm, encounterController.insertEncounter);

// GET /encounters/summaries?campaignId= - Summaries of one campaign's encounters (GM)
router.get("/summaries", requireGm, encounterController.getAllEncounterSummaries);

router.get("/prep", requireGm, prepController.getPrep);

// GET /encounters/:id/details?campaignId= - One encounter of that campaign (GM)
router.get("/:id/details", requireGm, encounterController.getEncounterDetails);

// Activity follows board access, including the selected running fight for players.
router.get("/:encounterId/history", historyController.getHistory);
router.get("/:encounterId/history/:operationId/rewind-preview", requireGm, historyController.previewRewind);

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
