import express, { type NextFunction, type Request, type Response } from "express";
import { MAX_AI_PICTURE_BYTES, type AiPicture } from "shared/domain/ai/chat.js";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import { readId } from "../chats/aiChatController.js";
import { aiCaller } from "../requireAi.js";
import pictureService from "./pictureService.js";

const MAX_NAME_LENGTH = 200;
const parse = express.raw({ type: "image/*", limit: MAX_AI_PICTURE_BYTES });

/** The picture's bytes as they are. */
export const pictureBody: express.RequestHandler = (req, res, next) => {
  parse(req, res, (error?: unknown) => {
    const isTooLarge = typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large";
    next(isTooLarge ? new HttpError(413, "A picture has at most 5 MB") : error);
  });
};

async function addPicture(req: Request, res: Response<AiPicture>, next: NextFunction) {
  try {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new ValidationError("Send the picture as its bytes, with an image content type");
    const name = typeof req.query.name === "string" ? req.query.name.replace(/\p{Cc}/gu, "").trim().slice(0, MAX_NAME_LENGTH) : "";
    res.status(201).json(await pictureService.addPicture(aiCaller(req).user.id, readId(req.params.id, "chat"), name || "Picture", body));
  } catch (err) { next(err); }
}

async function getPicture(req: Request, res: Response<Buffer>, next: NextFunction) {
  try {
    const picture = await pictureService.readPicture(aiCaller(req).user.id, readId(req.params.id, "chat"), readId(req.params.pictureId, "picture"));
    res.set({ "Content-Type": picture.mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" }).send(picture.data);
  } catch (err) { next(err); }
}

export default { addPicture, getPicture };
