import type { NextFunction, Request, Response } from "express";
import type { AiChatsDTO, AiProvidersDTO } from "shared/DTO/ai/chats.js";
import { MAX_AI_MARKED_TEXT, MAX_AI_PICTURES, MAX_AI_PINNED, MAX_AI_PROMPT_LENGTH, MAX_AI_TITLE_LENGTH, type AiAreaId, type AiChatSnapshot, type AiNoteContext } from "shared/domain/ai/chat.js";
import { isAreaId } from "src/ai/areas/areas.js";
import { readAiChoice, readAiFavorites } from "shared/domain/users/preferences.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { aiCaller } from "../requireAi.js";
import aiChatService from "./aiChatService.js";
import type { Wishes } from "./messageSetup.js";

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

export function readActiveNote(value: unknown): AiNoteContext | undefined {
  if (value === undefined) return undefined;
  const path = read(value, "path");
  if (typeof path !== "string") throw new ValidationError("activeNote.path must be a text");
  const lines = read(value, "lines");
  if (lines === undefined) return { path };
  const from = read(lines, "from");
  const to = read(lines, "to");
  if (!isLine(from) || !isLine(to) || from > to) throw new ValidationError("activeNote.lines must be from one line to a later one");
  const text = read(value, "text");
  if (text !== undefined && typeof text !== "string") throw new ValidationError("activeNote.text must be a text");
  return { path, lines: { from, to }, ...(text && { text: text.slice(0, MAX_AI_MARKED_TEXT) }) };
}

const isLine = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function readPinned(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(path => typeof path === "string")) throw new ValidationError("pinned must be a list of paths");
  const paths = [...new Set<string>(value)];
  if (paths.length > MAX_AI_PINNED) throw new ValidationError(`At most ${MAX_AI_PINNED} notes can be pinned`);
  return paths.length > 0 ? paths : undefined;
}

function readPromptText(value: unknown, hasPictures: boolean): string {
  if (typeof value !== "string" || (!value.trim() && !hasPictures)) throw new ValidationError("Write a message first");
  if (value.length > MAX_AI_PROMPT_LENGTH) throw new ValidationError(`A message has at most ${MAX_AI_PROMPT_LENGTH} characters`);
  return value;
}

function readFlag(value: unknown, field: string): true | undefined {
  if (value !== undefined && typeof value !== "boolean") throw new ValidationError(`${field} must be true or false`);
  return value || undefined;
}

export function readWishes(body: unknown): Wishes {
  const prompt = read(body, "prompt");
  const profile = read(body, "profile");
  const beside = read(body, "beside");
  if (prompt !== undefined && typeof prompt !== "string") throw new ValidationError("prompt must be a path");
  if (profile !== undefined && profile !== null && typeof profile !== "string") throw new ValidationError("profile must be a path or null");
  if (beside !== undefined && typeof beside !== "string") throw new ValidationError("beside must be a path");
  return {
    prompt, profile, beside,
    readOnly: readFlag(read(body, "readOnly"), "readOnly"),
    modelByHand: readFlag(read(body, "modelByHand"), "modelByHand"),
  };
}

function readPictureIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError("pictures must be a list of ids");
  const ids = [...new Set(value.map(id => readId(id, "picture")))];
  if (ids.length > MAX_AI_PICTURES) throw new ValidationError(`At most ${MAX_AI_PICTURES} pictures go with a message`);
  return ids;
}

async function getProviders(req: Request, res: Response<AiProvidersDTO>, next: NextFunction) {
  try {
    res.json(await aiChatService.getProviders(aiCaller(req).user.id));
  } catch (err) { next(err); }
}

async function refreshProvider(req: Request, res: Response<AiProvidersDTO>, next: NextFunction) {
  try {
    res.json(await aiChatService.refreshProvider(aiCaller(req).user.id, String(req.params.id), readArea(read(req.body, "area"))));
  } catch (err) { next(err); }
}

function readChoice(body: unknown) {
  const choice = readAiChoice(body);
  if (!choice) throw new ValidationError("modelId and options are required");
  return choice;
}

async function chooseModel(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const providerId = read(req.body, "providerId");
    if (providerId !== undefined && typeof providerId !== "string") throw new ValidationError("providerId must be a text");
    await aiChatService.chooseModel(aiCaller(req).user.id, readId(req.params.id, "chat"), readChoice(req.body), providerId);
    res.status(204).end();
  } catch (err) { next(err); }
}

async function chooseForNewChats(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const providerId = read(req.body, "providerId");
    if (typeof providerId !== "string") throw new ValidationError("providerId is required");
    await aiChatService.chooseForNewChats(aiCaller(req).user.id, providerId, readChoice(req.body));
    res.status(204).end();
  } catch (err) { next(err); }
}

async function setFavorites(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const favorites = readAiFavorites(read(req.body, "favorites"));
    if (!favorites) throw new ValidationError("favorites must be a list of models");
    await aiChatService.setFavorites(aiCaller(req).user.id, favorites);
    res.status(204).end();
  } catch (err) { next(err); }
}

async function getChats(req: Request, res: Response<AiChatsDTO>, next: NextFunction) {
  try {
    res.json({ chats: await aiChatService.listChats(aiCaller(req).user.id, readArea(req.query.area)) });
  } catch (err) { next(err); }
}

async function createChat(req: Request, res: Response<AiChatSnapshot>, next: NextFunction) {
  try {
    const providerId = read(req.body, "providerId");
    if (providerId !== undefined && typeof providerId !== "string") throw new ValidationError("providerId must be a text");
    res.status(201).json(await aiChatService.createChat(aiCaller(req).user.id, readArea(read(req.body, "area")), providerId));
  } catch (err) { next(err); }
}

async function getChat(req: Request, res: Response<AiChatSnapshot>, next: NextFunction) {
  try {
    res.json(await aiChatService.readChat(aiCaller(req).user.id, readId(req.params.id, "chat")));
  } catch (err) { next(err); }
}

async function renameChat(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const title = read(req.body, "title");
    const name = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > MAX_AI_TITLE_LENGTH) throw new ValidationError(`A name has 1 to ${MAX_AI_TITLE_LENGTH} characters`);
    await aiChatService.renameChat(aiCaller(req).user.id, readId(req.params.id, "chat"), name);
    res.status(204).end();
  } catch (err) { next(err); }
}

async function deleteChat(req: Request, res: Response<void>, next: NextFunction) {
  try {
    await aiChatService.deleteChat(aiCaller(req).user.id, readId(req.params.id, "chat"));
    res.status(204).end();
  } catch (err) { next(err); }
}

async function sendPrompt(req: Request, res: Response<void>, next: NextFunction) {
  try {
    const activeNote = readActiveNote(read(req.body, "activeNote"));
    const pinned = readPinned(read(req.body, "pinned"));
    const pictures = readPictureIds(read(req.body, "pictures"));
    await aiChatService.sendPrompt(aiCaller(req), readId(req.params.id, "chat"), {
      id: readId(read(req.body, "id"), "message"), role: "user", text: readPromptText(read(req.body, "text"), pictures.length > 0),
      ...(activeNote && { activeNote }), ...(pinned && { pinned }),
    }, pictures, readWishes(req.body));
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

export default { refreshProvider, chooseModel, chooseForNewChats, setFavorites, getProviders, getChats, createChat, getChat, renameChat, deleteChat, sendPrompt, stopAnswer, answerApproval };
