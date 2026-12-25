import type { NextFunction, Request, Response } from "express";
import type { AiChatsDTO, AiProvidersDTO } from "shared/DTO/ai/chats.js";
import { MAX_AI_PROMPT_LENGTH, type AiAreaId, type AiChatSnapshot, type AiNoteContext } from "shared/domain/ai/chat.js";
import { isAreaId } from "src/ai/areas/areas.js";
import { describeProviders } from "src/ai/providers.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { aiCaller } from "../requireAi.js";
import aiChatService from "./aiChatService.js";

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

export const read = (body: unknown, field: string): unknown => (typeof body === "object" && body !== null ? Reflect.get(body, field) : undefined);

export function readId(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new ValidationError(`Invalid ${label}`);
  return value;
}

function readArea(value: unknown): AiAreaId {
  if (!isAreaId(value)) throw new ValidationError("Unknown area");
  return value;
}

function readActiveNote(value: unknown): AiNoteContext | undefined {
  if (value === undefined) return undefined;
  const path = read(value, "path");
  if (typeof path !== "string") throw new ValidationError("activeNote.path must be a text");
  return { path };
}

function readPromptText(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError("Write a message first");
  if (value.length > MAX_AI_PROMPT_LENGTH) throw new ValidationError(`A message has at most ${MAX_AI_PROMPT_LENGTH} characters`);
  return value;
}

async function getProviders(_req: Request, res: Response<AiProvidersDTO>, next: NextFunction) {
  try {
    res.json({ providers: describeProviders() });
  } catch (err) { next(err); }
}

async function getChats(req: Request, res: Response<AiChatsDTO>, next: NextFunction) {
  try {
    res.json({ chats: await aiChatService.listChats(aiCaller(req).user.id, readArea(req.query.area)) });
  } catch (err) { next(err); }
}

async function createChat(req: Request, res: Response<AiChatSnapshot>, next: NextFunction) {
  try {
    res.status(201).json(await aiChatService.createChat(aiCaller(req).user.id, readArea(read(req.body, "area"))));
  } catch (err) { next(err); }
}

async function getChat(req: Request, res: Response<AiChatSnapshot>, next: NextFunction) {
  try {
    res.json(await aiChatService.readChat(aiCaller(req).user.id, readId(req.params.id, "chat")));
  } catch (err) { next(err); }
}

async function sendPrompt(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const activeNote = readActiveNote(read(req.body, "activeNote"));
    await aiChatService.sendPrompt(aiCaller(req), readId(req.params.id, "chat"), {
      id: readId(read(req.body, "id"), "message"), role: "user", text: readPromptText(read(req.body, "text")), ...(activeNote && { activeNote }),
    });
    res.status(204).end();
  } catch (err) { next(err); }
}

async function stopAnswer(req: Request, res: Response<void>, next: NextFunction) {
  try {
    await aiChatService.stopAnswer(aiCaller(req).user.id, readId(req.params.id, "chat"), readId(read(req.body, "answerId"), "answer"));
    res.status(204).end();
  } catch (err) { next(err); }
}

async function answerApproval(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const choiceId = read(req.body, "choiceId");
    if (typeof choiceId !== "string" || !choiceId) throw new ValidationError("choiceId is required");
    await aiChatService.answerApproval(
      aiCaller(req).user.id, readId(req.params.id, "chat"), readId(req.params.approvalId, "approval"), choiceId);
    res.status(204).end();
  } catch (err) { next(err); }
}

export default { getProviders, getChats, createChat, getChat, sendPrompt, stopAnswer, answerApproval };
