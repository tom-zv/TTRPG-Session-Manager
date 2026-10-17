import express from "express";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import pcSheetController from "./pcSheetController.js";

const router = express.Router();

// Base route - /api/dnd5e/party-levels. GM only; the campaign comes from ?campaignId= as on the sheet routes.
// GET /?campaignId= - { party: PcPartyLevelRow[] }, the campaign's party PCs in name order.
// POST /?campaignId= - Body: PcPartyLevelGrant. Raises each granted level to toLevel, never lowers it. Answers as GET.
router.get("/", userAuth(), requireGm, pcSheetController.getPartyLevels);
router.post("/", userAuth(), requireGm, pcSheetController.grantPartyLevels);

export default router;
