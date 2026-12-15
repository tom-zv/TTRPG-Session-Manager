import express from "express";
import { HttpError } from "src/api/HttpErrors.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import controller from "./pcCatalogController.js";

const parseJson = express.json({ strict: false });
const catalogJson: express.RequestHandler = (req, res, next) => {
  parseJson(req, res, (error?: unknown) => {
    if (error && typeof error === "object" && "status" in error
      && typeof error.status === "number" && error.status >= 400 && error.status < 500) {
      next(new HttpError(error.status, "Invalid PC option request body."));
      return;
    }
    next(error);
  });
};

const router = express.Router();
router.use(userAuth());
router.get("/", controller.listOptions);
router.post("/resolve", catalogJson, controller.resolveOptions); // {@option} mentions (OptionResolveRequest)
router.post("/eligible", catalogJson, trimBodyStrings, controller.eligibleOptions);
router.get("/:id", controller.getOption);
router.get("/:id/usage", requireGm, controller.getUsage);
router.post("/", requireGm, catalogJson, trimBodyStrings, controller.createOption);
router.put("/:id", requireGm, catalogJson, trimBodyStrings, controller.replaceOption);
router.delete("/:id", requireGm, controller.deleteOption); // soft delete; ?cascade=1 includes the options below it; &expected=n refuses unless exactly n are
router.get("/:id/official", requireGm, controller.getOfficial);
router.post("/:id/reset", requireGm, controller.resetOption);
router.post("/:id/duplicate", requireGm, catalogJson, trimBodyStrings, controller.duplicateOption);
router.put("/:id/visibility", requireGm, catalogJson, controller.setVisibility);
router.get("/:id/campaigns", requireGm, controller.getCampaigns);
router.put("/:id/campaigns", requireGm, catalogJson, controller.setCampaigns);

export default router;
