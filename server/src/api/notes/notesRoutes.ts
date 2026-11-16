import express from "express";
import { HttpError } from "src/api/HttpErrors.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import notesController from "./notesController.js";

// Base route - api/notes (GM only)
const router = express.Router();
router.use(userAuth(), requireGm);
router.get("/tree", notesController.getTree);
router.get("/note", notesController.getNote);
router.get("/asset", notesController.getAsset);
// Raw bytes, not express.text: that drops a leading BOM, and a note is stored byte-exact (D5).
// No trimBodyStrings: a note's whitespace is content.
const rawNote = express.raw({ type: "text/markdown", limit: "1mb" });
const noteBody: express.RequestHandler = (req, res, next) => {
  rawNote(req, res, (error?: unknown) => {
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
      next(new HttpError(413, "Note is larger than 1 MB"));
      return;
    }
    next(error);
  });
};
router.put("/note", noteBody, notesController.putNote);
export default router;
