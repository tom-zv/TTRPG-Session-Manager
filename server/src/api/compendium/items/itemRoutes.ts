import express from "express";
import itemController from "./itemController.js";
import { userAuth, requireGm } from "src/middleware/userAuth.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

const router = express.Router();

// Base route - /api/dnd5e/items
// Every route needs a signed-in user. Players read only visible items; a hidden item answers like a
// missing one.
router.use(userAuth());

// GET /items - One page of summaries with total and filter choices (query: ItemListParams)
router.get("/", itemController.listItems);

// GET /items/rows - The same list as the Compendium shows it, one ItemRow per item (query: ItemListParams)
router.get("/rows", itemController.listItemRows);

// POST /items/resolve - Resolve a batch of item references (body: ItemResolveRequest)
router.post("/resolve", itemController.resolveItems);

// GET /items/:id - One item with its normalized details
router.get("/:id", itemController.getItemById);

// GET /items/:id/members - A page of a family's specifics, a group's members or a pack's contents
router.get("/:id/members", itemController.getItemMembers);

// GET /items/:id/usage - The records that use the item, in the read's campaign (RecordUsage)
router.get("/:id/usage", requireGm, itemController.getItemUsage);

// POST /items - Create a homebrew item (body: ItemCreateRequest); `kind` makes a family or a group
router.post("/", requireGm, trimBodyStrings, itemController.createItem);

// PUT /items/:id - Replace an item's editable fields in place; an imported item becomes edited. A new
// name or source repairs the references to it (ItemWriteResult)
router.put("/:id", requireGm, trimBodyStrings, itemController.updateItem);

// GET /items/:id/official - The upstream version in the PUT body shape (409 for homebrew)
router.get("/:id/official", requireGm, itemController.getOfficialItem);

// POST /items/:id/reset - Restore the upstream version and clear the edited flag (409 for homebrew)
router.post("/:id/reset", requireGm, itemController.resetItem);

// POST /items/:id/duplicate - A homebrew copy of any item, a family or group included, or a full create
// input saved as a copy of it (body: ItemDuplicateRequest)
router.post("/:id/duplicate", requireGm, trimBodyStrings, itemController.duplicateItem);

// PUT /items/:id/relations - The members of a family or group (body: ItemRelationsInput)
router.put("/:id/relations", requireGm, itemController.setItemRelations);

// PUT /items/:id/visibility - Hide or show an item to players (body: ItemVisibilityInput)
router.put("/:id/visibility", requireGm, itemController.setItemVisibility);

// PUT /items/:id/campaigns - Every campaign or only the listed ones (body: ItemCampaignsInput)
router.put("/:id/campaigns", requireGm, itemController.setItemCampaigns);

// DELETE /items/:id - Soft-delete an item. Inventories keep their rows.
router.delete("/:id", requireGm, itemController.deleteItem);

export default router;
