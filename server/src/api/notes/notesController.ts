import { STATUS_CODES } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { MAX_OPEN_NOTES, MAX_TRASH_SOURCES, type NoteChangeDTO, type NoteChangesRequestDTO, type NoteOperationRecovery, type NoteSaveReason } from "shared/DTO/notes/types.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import { assertMayChangeNotes } from "src/api/ai/instructionNotes.js";
import notesService from "./notesService.js";
import { isPastedImageType } from "./vaultStore.js";

/** The `path` query value as a single string; a missing, repeated or nested value is a 400. */
function readPathQuery(req: Request): string {
  const value: unknown = req.query.path;
  if (typeof value !== "string") throw new ValidationError("path is required");
  return value;
}

/** A note path from the `note` query value; it must be a single valid note path (400 otherwise). */
function readNoteQuery(req: Request): string {
  const value: unknown = req.query.note;
  if (typeof value !== "string") throw new ValidationError("note is required");
  const problem = validateNotePath(value);
  if (problem) throw new ValidationError(problem);
  return value;
}

/** The request's media type without parameters, lower-cased; "" when there is no Content-Type. */
function mediaTypeOf(req: Request): string {
  return (req.header("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
}

/** The content hash from `If-Match: "<hash>"` (quotes optional); a save without it is a 428. */
function readIfMatch(req: Request): string {
  const ifMatch = req.header("If-Match");
  if (ifMatch === undefined) throw new HttpError(428, "If-Match is required");
  const hash = ifMatch.trim().replace(/^"(.*)"$/, "$1").trim();
  if (!/^[a-f0-9]{64}$/.test(hash)) {
    throw new ValidationError("If-Match must be the note's content hash");
  }
  return hash;
}

const SAVE_REASONS: readonly NoteSaveReason[] = ["save", "autosave", "cue", "restore"];

/** What a save is for; `save` when the request does not say. */
function readSaveReason(req: Request): NoteSaveReason {
  const asked: unknown = req.query.reason;
  if (asked === undefined) return "save";
  const reason = SAVE_REASONS.find(known => known === asked);
  if (!reason) throw new ValidationError(`reason must be one of: ${SAVE_REASONS.join(", ")}`);
  return reason;
}

/** A text field of a JSON body, exactly as sent; 400 when it is missing. */
function readTextField(req: Request, field: string): string {
  const body: unknown = req.body;
  const value: unknown = typeof body === "object" && body !== null ? Reflect.get(body, field) : undefined;
  if (typeof value !== "string" || !value) throw new ValidationError(`${field} is required`);
  return value;
}

async function getTree(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getTree());
  } catch (err) {
    next(err);
  }
}

/** What `POST /changes` asks; 400 unless `cursor` is a text or absent and `open` lists note paths. */
function readChangesRequest(req: Request): NoteChangesRequestDTO {
  const body: unknown = req.body;
  const read = (field: string): unknown => (typeof body === "object" && body !== null ? Reflect.get(body, field) : undefined);
  const cursor = read("cursor") ?? undefined;
  if (cursor !== undefined && typeof cursor !== "string") throw new ValidationError("cursor must be a text");
  const open = read("open");
  if (!Array.isArray(open) || open.length > MAX_OPEN_NOTES) {
    throw new ValidationError(`open must be a list of at most ${MAX_OPEN_NOTES} note paths`);
  }
  for (const path of open as unknown[]) {
    const problem = validateNotePath(path);
    if (problem) throw new ValidationError(problem);
  }
  return { ...(cursor !== undefined && { cursor }), open: open as string[] };
}

async function getChanges(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getChanges(readChangesRequest(req)));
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
      // Moving or closing a tab can cancel its in-flight image requests.
      if (!err || ("code" in err && err.code === "ECONNABORTED")) return;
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

async function putNote(req: Request, res: Response, next: NextFunction) {
  try {
    const path = readPathQuery(req);
    const expectedHash = readIfMatch(req);
    const reason = readSaveReason(req);
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) throw new ValidationError("Send the note as text/markdown");
    const content = body.toString("utf8");
    res.status(200).json(await notesService.saveNote(path, content, expectedHash, reason));
  } catch (err) {
    next(err);
  }
}

async function getVersions(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getVersions(readPathQuery(req)));
  } catch (err) {
    next(err);
  }
}

async function getVersion(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getVersion(readPathQuery(req), String(req.params.id)));
  } catch (err) {
    next(err);
  }
}

async function createNote(req: Request, res: Response, next: NextFunction) {
  try {
    const body: unknown = req.body;
    // Not trimmed: the path names a file exactly.
    const notePath: unknown = typeof body === "object" && body !== null && "path" in body ? body.path : undefined;
    const problem = validateNotePath(notePath);
    if (problem || typeof notePath !== "string") throw new ValidationError(problem ?? "path is required");
    res.status(201).json(await notesService.createNote(notePath, readTextField(req, "vaultId")));
  } catch (err) {
    next(err);
  }
}

async function createFolder(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await notesService.createFolder(readTextField(req, "path"), readTextField(req, "vaultId")));
  } catch (err) {
    next(err);
  }
}

async function duplicateNote(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await notesService.duplicateNote(readTextField(req, "path"), readTextField(req, "vaultId")));
  } catch (err) {
    next(err);
  }
}

async function createAsset(req: Request, res: Response, next: NextFunction) {
  try {
    const notePath = readNoteQuery(req);
    // The body parser only reads the supported types, so the type decides before the body does.
    const mediaType = mediaTypeOf(req);
    if (!isPastedImageType(mediaType)) throw new HttpError(415, "Paste a PNG or JPEG image");
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) throw new ValidationError("Send the image bytes");
    res.status(201).json(await notesService.createAsset(notePath, mediaType, body));
  } catch (err) {
    next(err);
  }
}

async function search(req: Request, res: Response, next: NextFunction) {
  try {
    const query: unknown = req.query.q;
    if (typeof query !== "string") throw new ValidationError("q is required");
    res.status(200).json(await notesService.search(query));
  } catch (err) {
    next(err);
  }
}

async function getReferences(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getReferences());
  } catch (err) {
    next(err);
  }
}

async function getOperations(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getOperations());
  } catch (err) {
    next(err);
  }
}

async function checkConnection(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.checkConnection(readTextField(req, "vaultId")));
  } catch (err) {
    next(err);
  }
}

/** The change a preview asks for; 400 when a field of its kind is missing. */
function readChange(req: Request): NoteChangeDTO {
  const kind = readTextField(req, "kind");
  switch (kind) {
    case "move": return { kind, source: readTextField(req, "source"), destination: readTextField(req, "destination") };
    case "restore": return { kind, entryId: readTextField(req, "entryId") };
    case "trash": {
      const sources: unknown = Reflect.get(req.body as object, "sources");
      if (!Array.isArray(sources) || sources.length === 0 || sources.length > MAX_TRASH_SOURCES
        || !sources.every(source => typeof source === "string" && source !== "")) {
        throw new ValidationError(`sources must be a list of 1 to ${MAX_TRASH_SOURCES} paths`);
      }
      return { kind, sources: sources as string[] };
    }
    default: throw new ValidationError("kind must be one of: move, trash, restore");
  }
}

async function previewOperation(req: Request, res: Response, next: NextFunction) {
  try {
    const change = readChange(req);
    res.status(200).json(await notesService.previewOperation(
      readTextField(req, "vaultId"), change, paths => assertMayChangeNotes(req, paths)));
  } catch (err) {
    next(err);
  }
}

async function getTrash(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getTrash());
  } catch (err) {
    next(err);
  }
}

async function getImages(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.getImages());
  } catch (err) {
    next(err);
  }
}

async function commitOperation(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(202).json(await notesService.commitOperation(readTextField(req, "vaultId"), readTextField(req, "operationId")));
  } catch (err) {
    next(err);
  }
}

const RECOVERIES: readonly NoteOperationRecovery[] = ["check", "restore", "keep"];

async function recoverOperation(req: Request, res: Response, next: NextFunction) {
  try {
    const asked = readTextField(req, "action");
    const action = RECOVERIES.find(known => known === asked);
    if (!action) throw new ValidationError(`action must be one of: ${RECOVERIES.join(", ")}`);
    res.status(200).json(await notesService.recoverOperation(readTextField(req, "vaultId"), readTextField(req, "operationId"), action));
  } catch (err) {
    next(err);
  }
}

async function getBackups(_req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.listBackups());
  } catch (err) {
    next(err);
  }
}

async function createBackup(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await notesService.takeBackup(readTextField(req, "vaultId")));
  } catch (err) {
    next(err);
  }
}

async function verifyBackup(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(200).json(await notesService.verify(readTextField(req, "vaultId"), readTextField(req, "backupId")));
  } catch (err) {
    next(err);
  }
}

async function recoverBackup(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await notesService.recover(readTextField(req, "vaultId"), readTextField(req, "backupId")));
  } catch (err) {
    next(err);
  }
}

export default {
  getTree,
  getChanges,
  getNote,
  getAsset,
  putNote,
  getVersions,
  getVersion,
  createNote,
  createAsset,
  createFolder,
  duplicateNote,
  search,
  getReferences,
  getOperations,
  checkConnection,
  previewOperation,
  commitOperation,
  recoverOperation,
  getTrash,
  getImages,
  getBackups,
  createBackup,
  verifyBackup,
  recoverBackup,
};
