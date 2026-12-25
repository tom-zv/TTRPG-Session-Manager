import { STATUS_CODES } from "node:http";
import express from "express";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import { guardInstructionNote } from "src/api/ai/instructionNotes.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import notesController from "./notesController.js";
import { MAX_PASTED_IMAGE_BYTES } from "./vaultStore.js";

/**
 * Turns a body-parser failure into an HttpError: too large is a 413 with `tooLarge`, malformed
 * JSON a 400, and any other client error (an unsupported charset, say) keeps its 4xx status.
 */
function parserError(error: unknown, tooLarge: string): unknown {
  if (typeof error !== "object" || error === null) return error;
  if ("type" in error && error.type === "entity.too.large") return new HttpError(413, tooLarge);
  if ("type" in error && error.type === "entity.parse.failed") {
    return new ValidationError("The request body is not valid JSON");
  }
  if ("status" in error && typeof error.status === "number" && error.status >= 400 && error.status < 500) {
    return new HttpError(error.status, STATUS_CODES[error.status] ?? "Bad request");
  }
  return error;
}

/** A raw-bytes body parser whose failures become HttpErrors (see parserError). */
function rawBody(type: string | string[], limit: number | string, tooLarge: string): express.RequestHandler {
  const parse = express.raw({ type, limit });
  return (req, res, next) => {
    parse(req, res, (error?: unknown) => next(parserError(error, tooLarge)));
  };
}

/** A JSON-only body parser: any other Content-Type, or no body, is a 400 before anything is read. */
function jsonBody(limit: number | string, tooLarge: string): express.RequestHandler {
  const parse = express.json({ limit });
  return (req, res, next) => {
    if (!req.is("application/json")) {
      next(new ValidationError("Send the request as application/json"));
      return;
    }
    parse(req, res, (error?: unknown) => next(parserError(error, tooLarge)));
  };
}

// Raw bytes, not express.text: that drops a leading BOM, and a note is stored byte-exact (D5).
// No trimBodyStrings: a note's whitespace is content, and a note path names a file exactly.
// This router is mounted ahead of the app-wide parsers, so each route reads only its own body
// type, and only after the GM check below.
const noteBody = rawBody("text/markdown", "1mb", "Note is larger than 1 MB");
const imageBody = rawBody(["image/png", "image/jpeg"], MAX_PASTED_IMAGE_BYTES, "Image is larger than 8 MiB");
const smallJsonBody = jsonBody("16kb", "Request body is too large");
// Up to 100 long paths of things to remove, or 40 of open notes.
const pathsJsonBody = jsonBody("512kb", "Request body is too large");

// Base route - api/notes (GM only)
const router = express.Router();
router.use(userAuth(), requireGm);
router.get("/tree", notesController.getTree);
// It changes nothing: a POST because the paths of the open notes do not fit in an address.
router.post("/changes", pathsJsonBody, notesController.getChanges);
router.get("/search", notesController.search);
router.get("/references", notesController.getReferences);
router.get("/note", notesController.getNote);
router.post("/note", smallJsonBody, guardInstructionNote, notesController.createNote);
router.put("/note", noteBody, guardInstructionNote, notesController.putNote);
router.get("/versions", notesController.getVersions);
router.get("/versions/:id", notesController.getVersion);
router.post("/note/duplicate", smallJsonBody, guardInstructionNote, notesController.duplicateNote);
router.post("/folder", smallJsonBody, notesController.createFolder);
router.get("/asset", notesController.getAsset);
router.post("/asset", imageBody, notesController.createAsset);
router.get("/operations", notesController.getOperations);
router.post("/operations/connection", smallJsonBody, notesController.checkConnection);
router.post("/operations/preview", pathsJsonBody, notesController.previewOperation);
router.post("/operations/commit", smallJsonBody, notesController.commitOperation);
router.post("/operations/recover", smallJsonBody, notesController.recoverOperation);
router.get("/trash", notesController.getTrash);
router.get("/images", notesController.getImages);
router.get("/backups", notesController.getBackups);
router.post("/backups", smallJsonBody, notesController.createBackup);
router.post("/backups/verify", smallJsonBody, notesController.verifyBackup);
router.post("/recovery", smallJsonBody, notesController.recoverBackup);
export default router;
