import express from "express";
import { HttpError } from "src/api/HttpErrors.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import controller from "./effectController.js";

const parseJson = express.json();
const effectJson: express.RequestHandler = (req, res, next) => {
  parseJson(req, res, (error?: unknown) => {
    if (error && typeof error === "object" && "status" in error
      && typeof error.status === "number" && error.status >= 400 && error.status < 500) {
      next(new HttpError(error.status, "Invalid effect request body."));
      return;
    }
    next(error);
  });
};

const router = express.Router();
router.use(userAuth());
router.get("/", controller.list);
router.post("/", effectJson, trimBodyStrings, controller.create);
// The Compendium list: EffectRow[], the same effects as "/" without their rules.
router.get("/rows", controller.rows);
// The full effects linked to one record, for its page.
router.get("/linked/:kind/:id", controller.linked);
router.get("/suggestions/:entityId", controller.suggestions);
router.get("/:id", controller.detail);
router.put("/:id", effectJson, trimBodyStrings, controller.edit);
router.delete("/:id", effectJson, controller.remove);
router.post("/:id/duplicate", effectJson, trimBodyStrings, controller.duplicate);
router.put("/:id/share", requireGm, effectJson, controller.share);
router.put("/:id/visibility", requireGm, effectJson, controller.visibility);
router.put("/:id/campaigns", requireGm, effectJson, controller.campaigns);
router.post("/:id/reset", requireGm, effectJson, controller.reset);
router.get("/:id/preferences/:entityId", controller.getChoice);
router.put("/:id/preferences/:entityId", effectJson, trimBodyStrings, controller.setChoice);

export default router;
