import express from "express";
import spellController from "./spellController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

const router = express.Router();

// Base route - /api/dnd5e/spells
// Every route needs a signed-in user and reads in the campaign `?campaignId=` names: players must
// give one they belong to and see only the visible spells there; a hidden spell answers like a missing one.
router.use(userAuth());

// GET /spells - Whole index (summaries); filtering happens on the client
router.get("/", spellController.getAllSpells);

// GET /spells/:id - One spell with its full text
router.get("/:id", spellController.getSpellById);

// GET /spells/:id/casters - GM only. Reads in one campaign, or across affected campaigns with scope=affected.
router.get("/:id/casters", requireGm, spellController.getSpellCasters);

// POST /spells - Create a spell (body: SpellCreateRequest)
router.post("/", requireGm, trimBodyStrings, spellController.createSpell);

// PUT /spells/:id - Replace a spell; marks it as edited so imports skip it
router.put("/:id", requireGm, trimBodyStrings, spellController.updateSpell);

// PUT /spells/:id/visibility - Hide or show a spell to players (body: SpellVisibilityInput)
router.put("/:id/visibility", requireGm, spellController.setSpellVisibility);

// PUT /spells/:id/campaigns - Every campaign or only the listed ones (body: SpellCampaignsInput)
router.put("/:id/campaigns", requireGm, spellController.setSpellCampaigns);

// DELETE /spells/:id - Delete a spell. Monsters keep their references by name.
router.delete("/:id", requireGm, spellController.deleteSpell);

export default router;
