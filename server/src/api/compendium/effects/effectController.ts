import type { NextFunction, Request, Response } from "express";
import { isProtectedEffectField, type EffectChoice, type EffectPatch, type EffectSourceKind } from "shared/DTO/effects/library.js";
import { isCompendiumId, validateCampaignsInput, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { effectAccess } from "./effectAccess.js";
import * as service from "./effectService.js";

function id(value: unknown) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!isCompendiumId(number)) throw new ValidationError("Invalid ID.");
  return number;
}

function viewer(req: Request) {
  if (Object.keys(req.query).some(key => key !== "campaignId")) throw new ValidationError("Unknown query parameter.");
  const campaignId = req.query.campaignId === undefined ? null : id(req.query.campaignId);
  return effectAccess((req as AuthRequest).userSession!.userDb, campaignId);
}

function fields(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) {
    throw new ValidationError("Invalid effect input.");
  }
  return input as Record<string, unknown>;
}

function command(req: Request, ...keys: string[]) {
  const { revision, ...input } = fields(req.body, ["revision", ...keys]);
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1 || revision > 0xffffffff) {
    throw new ValidationError("Expected an effect revision.");
  }
  return { revision, input };
}

function readPatch(input: unknown): EffectPatch {
  // Check even null removals before the service validates the merged record.
  const patch = fields(input, [
    "name", "category", "glyph", "tint", "description", "sources", "variants",
    "duration", "concentration", "saves", "conditions", "changes", "reminders", "reference", "endsWhen",
  ] satisfies (keyof EffectPatch)[]);
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === "string") patch[key] = value.trim();
  }
  return patch;
}

function readChoice(input: unknown): EffectChoice | null {
  if (input === null) return null;
  const choice = fields(input, ["pinned", "hidden", "added", "variantKey", "overrides"]);
  for (const flag of ["pinned", "hidden", "added"]) {
    if (choice[flag] !== undefined && typeof choice[flag] !== "boolean") throw new ValidationError("Invalid effect flag.");
  }
  if (choice.variantKey !== undefined && typeof choice.variantKey !== "string") throw new ValidationError("Invalid variant.");
  // The service validates the variant and overrides against the locked preset.
  return choice;
}

async function list(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.listEffects(viewer(req)));
  } catch (error) { next(error); }
}

async function rows(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.listEffectRows(viewer(req)));
  } catch (error) { next(error); }
}

const SOURCE_KINDS: readonly EffectSourceKind[] = ["spell", "item", "option", "entity"];

async function linked(req: Request, res: Response, next: NextFunction) {
  try {
    const kind = SOURCE_KINDS.find(value => value === req.params.kind);
    if (!kind) throw new ValidationError("Unknown source type.");
    res.json(await service.listLinkedEffects(viewer(req), kind, id(req.params.id)));
  } catch (error) { next(error); }
}

async function suggestions(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.suggestEffects(viewer(req), id(req.params.entityId)));
  } catch (error) { next(error); }
}

async function detail(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.getEffect(viewer(req), id(req.params.id)));
  } catch (error) { next(error); }
}

async function create(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await service.createHomebrewEffect(viewer(req), req.body));
  } catch (error) { next(error); }
}

async function edit(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision, input } = command(req, "patch", "sourceProjection");
    const patch = readPatch(input.patch);
    const { sourceProjection } = input;
    if ((sourceProjection !== undefined || Object.keys(patch).some(isProtectedEffectField)) && typeof sourceProjection !== "string") {
      throw new ValidationError("Expected the original source projection.");
    }
    res.json(await service.changeEffect(viewer(req), id(req.params.id), revision, { kind: "edit", patch, sourceProjection }));
  } catch (error) { next(error); }
}

async function duplicate(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision, input: { name } } = command(req, "name");
    if (name !== undefined && typeof name !== "string") throw new ValidationError("Invalid name.");
    res.status(201).json(await service.duplicateEffect(viewer(req), id(req.params.id), revision, name));
  } catch (error) { next(error); }
}

async function share(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision, input: { campaign, characterIds } } = command(req, "campaign", "characterIds");
    if (campaign !== undefined && typeof campaign !== "boolean") throw new ValidationError("Expected a sharing flag.");
    if (!Array.isArray(characterIds) || !characterIds.every(isCompendiumId)) throw new ValidationError("Expected character IDs.");
    res.json(await service.changeEffect(viewer(req), id(req.params.id), revision,
      { kind: "share", campaign, characterIds: [...new Set(characterIds)] }));
  } catch (error) { next(error); }
}

async function visibility(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision, input } = command(req, "scope", "hidden");
    const result = validateVisibilityInput(input);
    if (!result.ok) throw new ValidationError(result.error);
    res.json(await service.changeEffect(viewer(req), id(req.params.id), revision, { kind: "visibility", change: result.value }));
  } catch (error) { next(error); }
}

async function campaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision, input } = command(req, "campaignIds");
    const result = validateCampaignsInput(input);
    if (!result.ok) throw new ValidationError(result.error);
    res.json(await service.setEffectCampaigns(viewer(req), id(req.params.id), revision, result.value));
  } catch (error) { next(error); }
}

async function reset(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision } = command(req);
    res.json(await service.changeEffect(viewer(req), id(req.params.id), revision, { kind: "reset" }));
  } catch (error) { next(error); }
}

async function remove(req: Request, res: Response, next: NextFunction) {
  try {
    const { revision } = command(req);
    await service.deleteEffect(viewer(req), id(req.params.id), revision);
    res.status(204).end();
  } catch (error) { next(error); }
}

async function getChoice(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.getEffectChoice(viewer(req), id(req.params.entityId), id(req.params.id)));
  } catch (error) { next(error); }
}

async function setChoice(req: Request, res: Response, next: NextFunction) {
  try {
    const { choice } = fields(req.body, ["choice"]);
    await service.setEffectChoice(viewer(req), id(req.params.entityId), id(req.params.id), readChoice(choice));
    res.status(204).end();
  } catch (error) { next(error); }
}

export default { list, rows, linked, suggestions, detail, create, edit, duplicate, share, visibility, campaigns, reset, remove, getChoice, setChoice };
