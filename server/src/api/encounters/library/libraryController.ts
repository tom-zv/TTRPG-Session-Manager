import type { NextFunction, Request, Response } from "express";
import { isCompendiumId } from "shared/domain/compendiumScope.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { parseId } from "src/api/requestParams.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import service from "./libraryService.js";

function scope(req: Request) {
  if (Object.keys(req.query).some(key => key !== "campaignId")) throw new ValidationError("Unknown query parameter.");
  const campaignId = req.query.campaignId === undefined ? null : parseId(req.query.campaignId, "campaign ID");
  return { user: (req as AuthRequest).userSession!.userDb, campaignId };
}

function command(body: unknown, minimum: number, ...keys: string[]) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).some(key => key !== "revision" && !keys.includes(key))) throw new ValidationError("Invalid command.");
  const { revision, ...input } = body as Record<string, unknown>;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < minimum || revision > 0xffffffff) {
    throw new ValidationError("Invalid revision.");
  }
  return { revision, input };
}

async function read(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    const id = req.params.id === undefined ? undefined : parseId(req.params.id, "composition ID");
    const rows = await service.read(user, campaignId, id);
    res.json(id === undefined ? rows : rows[0]);
  } catch (error) { next(error); }
}

async function create(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    res.status(201).json(await service.create(user, campaignId, req.body));
  } catch (error) { next(error); }
}

async function edit(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    const { revision, input: { patch } } = command(req.body, 1, "patch");
    if (!patch || typeof patch !== "object" || Array.isArray(patch) || !Object.keys(patch).length) {
      throw new ValidationError("Expected a composition patch.");
    }
    res.json(await service.change(user, campaignId, parseId(req.params.id, "composition ID"), revision,
      { kind: "edit", patch: patch as Record<string, unknown> }));
  } catch (error) { next(error); }
}

async function duplicate(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    const { revision, input: { destinationCampaignId, name } } = command(req.body, 1, "destinationCampaignId", "name");
    if (destinationCampaignId !== null && !isCompendiumId(destinationCampaignId)) throw new ValidationError("Invalid destination.");
    if (name !== undefined && typeof name !== "string") throw new ValidationError("Invalid name.");
    res.status(201).json(await service.change(user, campaignId, parseId(req.params.id, "composition ID"), revision,
      { kind: "duplicate", destinationCampaignId, name }));
  } catch (error) { next(error); }
}

async function remove(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    const { revision } = command(req.body, 1);
    await service.change(user, campaignId, parseId(req.params.id, "composition ID"), revision, { kind: "delete" });
    res.status(204).end();
  } catch (error) { next(error); }
}

async function notes(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, campaignId } = scope(req);
    if (campaignId === null) throw new ValidationError("Select a campaign.");
    const id = parseId(req.params.encounterId, "encounter ID");
    if (req.method === "PUT") {
      const { revision, input: { text } } = command(req.body, 0, "text");
      if (typeof text !== "string") throw new ValidationError("Expected note text.");
      res.json(await service.notes(user, campaignId, id, { revision, text }));
    } else {
      res.json(await service.notes(user, campaignId, id));
    }
  } catch (error) { next(error); }
}

export default { read, create, edit, duplicate, remove, notes };
