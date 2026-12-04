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
router.get("/:id", controller.getOption);
router.post("/", requireGm, catalogJson, trimBodyStrings, controller.createOption);
router.put("/:id", requireGm, catalogJson, trimBodyStrings, controller.replaceOption);
router.put("/:id/visibility", requireGm, catalogJson, controller.setVisibility);

export default router;
