import express from "express";
import { HttpError } from "src/api/HttpErrors.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import notesController from "./notesController.js";
import { MAX_PASTED_IMAGE_BYTES } from "./vaultStore.js";

/** A raw-bytes body parser whose size error becomes a 413 with `tooLarge` as its message. */
function rawBody(type: string | string[], limit: number | string, tooLarge: string): express.RequestHandler {
  const parse = express.raw({ type, limit });
  return (req, res, next) => {
    parse(req, res, (error?: unknown) => {
      if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
        next(new HttpError(413, tooLarge));
        return;
      }
      next(error);
    });
  };
}

// Raw bytes, not express.text: that drops a leading BOM, and a note is stored byte-exact (D5).
// No trimBodyStrings: a note's whitespace is content, and a note path names a file exactly.
const noteBody = rawBody("text/markdown", "1mb", "Note is larger than 1 MB");
const imageBody = rawBody(["image/png", "image/jpeg"], MAX_PASTED_IMAGE_BYTES, "Image is larger than 8 MiB");

// Base route - api/notes (GM only)
const router = express.Router();
router.use(userAuth(), requireGm);
router.get("/tree", notesController.getTree);
router.get("/search", notesController.search);
router.get("/note", notesController.getNote);
router.post("/note", notesController.createNote);
router.put("/note", noteBody, notesController.putNote);
router.get("/asset", notesController.getAsset);
router.post("/asset", imageBody, notesController.createAsset);
export default router;
