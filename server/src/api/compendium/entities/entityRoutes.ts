import { iconByteLimit } from "shared/domain/encounters/dnd5e/catalog.js";
import { HttpError } from "src/api/HttpErrors.js";
import express from "express";
import entityController from "./entityController.js";
import pcSheetRoutes from "src/api/pcSheets/pcSheetRoutes.js";
import { patchEntitySettings } from "./entitySettingsController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

const router = express.Router({ mergeParams: true });

// Base route - /api/:system/entities
// Every route needs a signed-in user; changes need a GM, except a player's own characters (/mine and
// their inventories).
router.use(userAuth());

// POST /entities/batch - Batch fetch entity templates by IDs: the encounter template path. GMs read any.
//   Players read those on a board they may join (see assertMayJoin), hidden in the Compendium or not, since
//   everyone at the table gets its whole state, and those they run. Any other ID is left out of the answer.
router.post("/batch", entityController.getEntitiesByIds);

// GET /entities/summary?campaignId= - The Compendium list in that campaign (see
//   shared/domain/compendiumScope.ts): GMs every entity available there with its campaign state
//   (without a campaign, the library), players the visible ones; a player must name a campaign they are in.
router.get("/summary", entityController.getEntitySummaries);

// POST /entities/resolve?campaignId= - The one entity each of at most 100 references ({ name, source? })
//   names in that campaign, or null: missing, ambiguous and hidden from a player look the same.
//   Access as for /summary.
router.post("/resolve", entityController.resolveEntities);

// GET /entities/mine - The signed-in user's assigned player characters (Compendium "My characters").
// GET /entities/mine/:id - One of them; a missing, unassigned or non-PC ID is the same 404.
// Both sit before /:id so "mine" is not read as an ID.
router.get("/mine", entityController.getMyEntitySummaries);
router.get("/mine/:id", entityController.getMyEntityById);

// POST /entities/mine?campaignId= - A new player character run by the signed-in user, in the
//   campaign's party, listed only there and hidden from browsing. Body: PlayerCharacterInput.
//   From then on the player edits it through its PC sheet.
router.post("/mine", trimBodyStrings, entityController.createMyEntity);

// GET /entities/:id - GMs: the whole template, scoped to ?campaignId= when supplied. Players: the
//   reference sheet of an entity visible in ?campaignId= (no settings or controllers).
router.get("/:id", entityController.getEntityById);

// POST /entities?campaignId= - Insert a new entity. Body: CreateEntityBody ({ data, placement }).
router.post("/", requireGm, trimBodyStrings, entityController.insertEntity);

// PUT /entities/:id?campaignId= - Update an entity available in that campaign (else 404)
//   Editing an imported entity saves in place and marks it edited.
router.put("/:id", requireGm, trimBodyStrings, entityController.updateEntity);
// GET /entities/:id/official?campaignId= - The upstream version in the PUT body shape (409 for homebrew)
router.get("/:id/official", requireGm, entityController.getOfficialEntity);
// POST /entities/:id/reset?campaignId= - Restore the upstream version and clear the edited flag (409 for homebrew)
router.post("/:id/reset", requireGm, entityController.resetEntity);
// POST /entities/:id/duplicate?campaignId= - A homebrew copy, hidden, listed in that campaign, or a full
// create input saved as a copy of it. Body: DuplicateEntityRequest
router.post("/:id/duplicate", requireGm, trimBodyStrings, entityController.duplicateEntity);
router.patch("/:id/settings", requireGm, patchEntitySettings);
router.get("/icons/:key", entityController.getIcon);
const parsePng = express.raw({ type: "image/png", limit: iconByteLimit });
router.patch("/:id/catalog", requireGm, trimBodyStrings, (req, res, next) => {
  parsePng(req, res, error => next(error ? new HttpError(413, "Choose a PNG up to 512 KiB.") : undefined));
}, entityController.patchCatalog);

// PUT /entities/:id/visibility?campaignId= - Hide or show to players (body: CompendiumVisibilityInput)
router.put("/:id/visibility", requireGm, entityController.setEntityVisibility);
// PUT /entities/:id/campaigns?campaignId= - Every campaign or only the listed ones (body: CompendiumCampaignsInput)
router.put("/:id/campaigns", requireGm, entityController.setEntityCampaigns);

// GET /entities/:id/inventory - { items, revision }; GMs for PCs and featured NPCs, players for their
//   assigned PCs. Linked rows carry what the viewer may know of their catalog item.
// PUT /entities/:id/inventory - Replace the whole list (GMs; players for their assigned PCs, linking
//   only items they can see and keeping the links their read leaves out).
//   Body: { items: [{ name, quantity, notes?, itemId? }], expectedRevision? }; stale revision 409.
// POST /entities/:id/inventory/items - Append one catalog item to the latest list (GMs; players for
//   their assigned PCs, visible items only).
//   Body: { itemId, quantity, notes? }; 201 with { items, revision }.
// Unavailable reads and ineligible writes are 404. Names and notes are trimmed by the shared validators.
router.get("/:id/inventory", entityController.getEntityInventory);
router.put("/:id/inventory", entityController.replaceEntityInventory);
router.post("/:id/inventory/items", entityController.appendEntityInventoryItem);

router.use("/:id/pc-sheet", pcSheetRoutes);

// PUT /entities/:id/controllers - Assign the users who may run this entity
// Body: { userIds: number[] }
router.put("/:id/controllers", requireGm, entityController.setEntityControllers);

// DELETE /entities/:id?campaignId= - Delete (soft, except a player character) an entity available in that campaign (else 404)
router.delete("/:id", requireGm, entityController.deleteEntity);

export default router;
