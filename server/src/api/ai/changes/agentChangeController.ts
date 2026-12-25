import type { NextFunction, Request, Response } from "express";
import type { AiChangesResultDTO, AiChangeTextsDTO } from "shared/DTO/ai/chats.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { read, readId } from "../chats/aiChatController.js";
import { aiCaller } from "../requireAi.js";
import agentChangeService from "./agentChangeService.js";

/** More than any answer changes; a request for more is a mistake. */
const MAX_CHANGES = 2000;

const isChangeId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

function readChangeIds(body: unknown): number[] {
  const ids = read(body, "changes");
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_CHANGES || !ids.every(isChangeId)) throw new ValidationError("changes must be a list of changes");
  return ids;
}

async function getTexts(req: Request, res: Response<AiChangeTextsDTO>, next: NextFunction) {
  try {
    const id = Number(req.params.changeId);
    if (!isChangeId(id)) throw new ValidationError("Invalid change");
    res.json(await agentChangeService.readTexts(aiCaller(req).user.id, readId(req.params.id, "chat"), id));
  } catch (err) { next(err); }
}

async function undoChanges(req: Request, res: Response<AiChangesResultDTO>, next: NextFunction) {
  try {
    res.json({ changes: await agentChangeService.undo(aiCaller(req).user.id, readId(req.params.id, "chat"), readChangeIds(req.body)) });
  } catch (err) { next(err); }
}

async function keepChanges(req: Request, res: Response<AiChangesResultDTO>, next: NextFunction) {
  try {
    res.json({ changes: await agentChangeService.keep(aiCaller(req).user.id, readId(req.params.id, "chat"), readChangeIds(req.body)) });
  } catch (err) { next(err); }
}

export default { getTexts, undoChanges, keepChanges };
