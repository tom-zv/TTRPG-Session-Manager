import express from "express";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import controller from "./libraryController.js";

const router = express.Router();
router.use(userAuth(), requireGm);
router.get("/", controller.read);
router.post("/", trimBodyStrings, controller.create);
router.get("/notes/:encounterId", controller.notes);
router.put("/notes/:encounterId", trimBodyStrings, controller.notes);
router.get("/:id", controller.read);
router.put("/:id", trimBodyStrings, controller.edit);
router.post("/:id/duplicate", trimBodyStrings, controller.duplicate);
router.delete("/:id", controller.remove);

export default router;
