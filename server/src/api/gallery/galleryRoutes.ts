import express, { type RequestHandler } from "express";
import { GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";
import { requireGm, userAuth } from "src/middleware/userAuth.js";
import { HttpError, ValidationError } from "../HttpErrors.js";
import * as controller from "./galleryController.js";

function bounded(parse: RequestHandler): RequestHandler {
  return (req, res, next) => parse(req, res, (error?: unknown) => {
    if (!error) return next();
    if (typeof error === "object" && "status" in error && error.status === 413) {
      return next(new HttpError(413, "Gallery request is too large"));
    }
    next(new ValidationError("Invalid gallery request body"));
  });
}

const router = express.Router({ mergeParams: true });
const json = bounded(express.json({ limit: "128kb" }));
router.use(userAuth());
router.get("/summary", controller.summary);
router.get("/index", controller.index);
router.get("/images/:id", controller.image);
router.get("/images/:id/thumb", controller.media("thumb"));
router.get("/images/:id/display", controller.media("display"));
router.get("/shares/:id", controller.event);
router.put("/read", json, controller.read);

router.get("/{*path}", (_req, res) => { res.sendStatus(404); });
router.use(requireGm);
router.post("/images", bounded(express.raw({ type: ["image/*", "application/octet-stream"], limit: GALLERY_LIMITS.bytes })), controller.upload);
router.use(json, trimBodyStrings);
router.post("/url-preview", controller.preview);
router.post("/shares", controller.share);
router.patch("/images/:id", controller.edit);
router.post("/images/:id/hide", controller.hide);
router.post("/images/:id/copies", controller.copy);
router.post("/albums", controller.album);
router.patch("/albums/:id", controller.album);
router.delete("/albums/:id", controller.removeAlbum);
router.post("/sessions", controller.group(true));
router.patch("/sessions/:id", controller.rename);
router.put("/sessions/assign", controller.group(false));
router.use((_req, res) => { res.sendStatus(404); });
export default router;
