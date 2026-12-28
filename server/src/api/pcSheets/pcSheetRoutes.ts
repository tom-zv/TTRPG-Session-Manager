import express from "express";
import pcSheetController from "./pcSheetController.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

const router = express.Router({ mergeParams: true });

// Base route - /api/:system/entities/:id/pc-sheet, mounted in entityRoutes after its userAuth().
// PC character sheets (D&D 5e), always in a campaign: owners for their characters in its party,
// GMs for any PC available there. Others, NPCs included, get the same 404. Body shapes and the 409
// body (PcSheetConflict: message, reason, domain?, latest scoped sheet) are in shared/DTO/pcSheets.
// GET /entities/:id/pc-sheet?campaignId= - The PcSheet; a PC without a sheet projects its defaults.
// GET /entities/:id/pc-sheet/artificer?campaignId= - Visible workshop item and spell options.
// PUT /entities/:id/pc-sheet/build?campaignId= - Body: PcBuildSave. Stale expectedRevision: 409.
// POST /entities/:id/pc-sheet/commands?campaignId= - Body: PcSheetCommand with its expected revisions.
router.get("/", pcSheetController.getPcSheet);
router.get("/artificer", pcSheetController.artificerOptions);
router.put("/build", trimBodyStrings, pcSheetController.savePcBuild);
router.post("/commands", trimBodyStrings, pcSheetController.runPcSheetCommand);

export default router;
