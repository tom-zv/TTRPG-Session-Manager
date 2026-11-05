import { STATUS_CODES } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import notesService from "./notesService.js";

/** The `path` query value as a single string; a missing, repeated or nested value is a 400. */
function readPathQuery(req: Request): string {
  const value: unknown = req.query.path;
  if (typeof value !== "string") throw new ValidationError("path is required");
  return value;
}

async function getTree(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getTree());
  } catch (err) {
    next(err);
  }
}

async function getNote(req: Request, res: Response, next: NextFunction) {
  try {
    const path = readPathQuery(req);
    res.status(200).json(await notesService.getNote(path));
  } catch (err) {
    next(err);
  }
}

async function getAsset(req: Request, res: Response, next: NextFunction) {
  try {
    const path = readPathQuery(req);
    const { absolutePath, contentType } = await notesService.getAsset(path);
    res.set({
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, max-age=0, must-revalidate",
    });
    // The vault root itself may sit under a dot folder; the store has already refused any dot
    // segment inside the vault.
    res.sendFile(absolutePath, { dotfiles: "allow" }, (err) => {
      if (!err) return;
      if (res.headersSent) return next(err);

      // Let the error handler set the JSON type and keep any Content-Range set by sendFile.
      res.removeHeader("Content-Type");
      const status = "statusCode" in err ? err.statusCode : undefined;
      if (typeof status === "number" && status >= 400 && status < 500) {
        const message = status === 404 ? "Asset not found" : STATUS_CODES[status];
        return next(new HttpError(status, message));
      }
      next(err);
    });
  } catch (err) {
    next(err);
  }
}

export default { getTree, getNote, getAsset };
