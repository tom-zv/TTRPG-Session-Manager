import type { RequestHandler, Response } from "express";
import type { EditImage, ShareImage } from "shared/DTO/gallery/types.js";
import { GALLERY_LIMITS as limits } from "shared/domain/gallery/gallery.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { HttpError, ValidationError } from "../HttpErrors.js";
import { parseId } from "../requestParams.js";
import type { Scope } from "./galleryModel.js";
import * as service from "./galleryService.js";
import { urlPreview } from "./urlPreview.js";

function invalid(): never { throw new ValidationError("Invalid gallery request"); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
const id = (value: unknown) => typeof value === "number" ? parseId(value, "ID") : invalid();
const nullable = (value: unknown) => value === null ? null : id(value);
const text = (value: unknown, max: number = limits.name) =>
  typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : invalid();
const batch = (value: unknown): unknown[] =>
  Array.isArray(value) && value.length && value.length <= limits.batch ? value : invalid();

function request(body: Record<string, unknown>) {
  const requestId = text(body.requestId, 36);
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId)) invalid();
  return { requestId, expectedRevision: id(body.expectedRevision) };
}

export function shareCommand(body: Record<string, unknown>): ShareImage {
  const { audience, mode } = body;
  if (Object.keys(body).some(key => !["requestId", "expectedRevision", "imageId", "audience", "mode", "userIds"].includes(key))) invalid();
  const common = { ...request(body), imageId: id(body.imageId) };
  if (audience === "party" && !("userIds" in body) && (mode === "notify" || mode === "open" || mode === "quiet")) {
    return { ...common, audience, mode };
  }
  if (audience === "private" && (mode === "notify" || mode === "open")) {
    const userIds = [...new Set(batch(body.userIds).map(id))].sort((a, b) => a - b);
    return { ...common, audience, mode, userIds };
  }
  return invalid();
}

function sendBytes(res: Response, bytes: Buffer, mime: string) {
  res.set({ "Content-Type": mime, "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline; filename=image" });
  res.send(bytes);
}

type Action = (scope: Scope, body: Record<string, unknown>, itemId: number, res: Response) => Promise<unknown>;
function handle(action: Action): RequestHandler {
  return async (req: AuthRequest, res, next) => {
    try {
      const user = req.userSession!.userDb;
      const scope = { campaignId: parseId(req.params.campaignId, "campaign ID"), userId: user.id, gm: !!user.is_gm };
      const itemId = req.params.id === undefined ? 0 : parseId(req.params.id, "ID");
      res.set("Cache-Control", "private, no-store");
      const result = await action(scope, object(req.body ?? {}), itemId, res);
      if (!res.headersSent) res.json(result);
    } catch (error) { next(error); }
  };
}

export const summary = handle(scope => service.summary(scope));
export const index = handle(scope => service.index(scope));
export const image = handle((scope, _, imageId) => service.image(scope, imageId));
export const event = handle((scope, _, shareId) => service.event(scope, shareId));
export const media = (variant: "display" | "thumb") => handle(async (scope, _, imageId, res) => {
  sendBytes(res, await service.media(scope, imageId, variant), "image/webp");
});
export const preview = handle(async (scope, body, _, res) => {
  await service.read(scope, async () => undefined);
  const { bytes, mime } = await urlPreview(text(body.url, 8192));
  sendBytes(res, bytes, mime);
});
export const upload = handle(async (scope, body, _, res) => {
  if (!Buffer.isBuffer(body)) throw new HttpError(415, "Send image bytes");
  const result = await service.importImage(scope, body);
  res.status(result.reused ? 200 : 201);
  return result;
});
export const read = handle((scope, body) => service.acknowledge(scope, batch(body.reads).map(item => {
  const row = object(item);
  return { imageId: id(row.imageId), throughShareId: id(row.throughShareId) };
})));
export const share = handle((scope, body) => service.share(scope, shareCommand(body)));
export const copy = handle((scope, body, imageId) => service.copy(scope, imageId, request(body)));
export const hide = handle((scope, body, imageId) =>
  service.updateImage(scope, imageId, { expectedRevision: id(body.expectedRevision) }, true));
export const edit = handle((scope, body, imageId) => {
  const command: EditImage = { expectedRevision: id(body.expectedRevision) };
  if ("title" in body) command.title = body.title === null || body.title === "" ? null : text(body.title, limits.title);
  if ("albumId" in body) command.albumId = nullable(body.albumId);
  if ("tags" in body) {
    if (!Array.isArray(body.tags) || body.tags.length > limits.tags) invalid();
    command.tags = [...new Set(body.tags.map(tag => text(tag, limits.tag)))];
  }
  if (Object.keys(command).length === 1) invalid();
  return service.updateImage(scope, imageId, command);
});
export const album = handle((scope, body, albumId) => service.album(scope, {
  ...(!albumId || "name" in body ? { name: text(body.name) } : {}),
  ...("parentId" in body ? { parentId: nullable(body.parentId) } : {}),
}, albumId || undefined, albumId ? id(body.expectedRevision) : undefined));
export const removeAlbum = handle((scope, body, albumId) => service.album(scope, null, albumId, id(body.expectedRevision)));
export const rename = handle((scope, body, sessionId) => service.renameSession(scope, sessionId, text(body.name), id(body.expectedRevision)));
export const group = (create: boolean) => handle((scope, body) => {
  const assignments = batch(body.assignments).map(item => {
    const row = object(item);
    return { shareId: id(row.shareId), expectedSessionId: nullable(row.expectedSessionId) };
  });
  return service.group(scope, create ? { assignments, name: text(body.name) } : { assignments, sessionId: nullable(body.sessionId) });
});
