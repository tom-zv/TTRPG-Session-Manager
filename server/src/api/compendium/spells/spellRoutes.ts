import express from "express";
import spellController from "./spellController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

const router = express.Router();

// Base route - /api/dnd5e/spells
// Every route needs a signed-in user and reads in the campaign `?campaignId=` names: players must
// give one they belong to and see only the visible spells there; a hidden spell answers like a missing one.
router.use(userAuth());

// GET /spells - Whole index (summaries), or the spells matching origin, source and listOptionId (SpellListQuery)
router.get("/", spellController.getAllSpells);

// GET /spells/:id - One spell with its full text
router.get("/:id", spellController.getSpellById);

// GET /spells/:id/usage - GM only (SpellUsage). Reads in one campaign, or across affected campaigns with scope=affected.
router.get("/:id/usage", requireGm, spellController.getSpellUsage);

// GET and PUT /spells/:id/lists - GM only. The classes and subclasses with the spell on their list (SpellLists)
// PATCH /spells/:id/lists - GM only. Adds and removes only the lists it names (SpellListsChange); answers SpellLists
router.get("/:id/lists", requireGm, spellController.getLists);
router.put("/:id/lists", requireGm, spellController.setLists);
router.patch("/:id/lists", requireGm, spellController.changeLists);

// GET /spells/:id/official - GM only. The imported version, as a SpellInput; 409 for homebrew
router.get("/:id/official", requireGm, spellController.getOfficial);

// POST /spells/:id/reset - Restore the official version (SpellWriteResult)
router.post("/:id/reset", requireGm, spellController.resetSpell);

// POST /spells/:id/duplicate - Make a homebrew copy, or save a full create input as one (body: SpellDuplicateRequest)
router.post("/:id/duplicate", requireGm, trimBodyStrings, spellController.duplicateSpell);

// POST /spells - Create a spell (body: SpellCreateRequest)
router.post("/", requireGm, trimBodyStrings, spellController.createSpell);

// PUT /spells/:id - Replace a spell; a change marks it as edited so imports keep it, and a new name
// or source repairs the references to it (SpellWriteResult)
router.put("/:id", requireGm, trimBodyStrings, spellController.updateSpell);

// PUT /spells/:id/visibility - Hide or show a spell to players (body: SpellVisibilityInput)
router.put("/:id/visibility", requireGm, spellController.setSpellVisibility);

// PUT /spells/:id/campaigns - Every campaign or only the listed ones (body: SpellCampaignsInput)
router.put("/:id/campaigns", requireGm, spellController.setSpellCampaigns);

// DELETE /spells/:id - Soft-delete a spell. Monsters and sheets keep its name.
router.delete("/:id", requireGm, spellController.deleteSpell);

export default router;
