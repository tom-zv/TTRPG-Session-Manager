import type { NextFunction, Request, Response } from "express";
import { validatePcEligibility } from "shared/DTO/pcCatalog/eligibility.js";
import { PC_CATALOG_KINDS, PC_CATALOG_ORIGINS } from "shared/DTO/pcCatalog/types.js";
import {
  PC_CATALOG_LIMITS, validatePcCatalogCampaigns, validatePcCatalogCreate, validatePcCatalogDuplicate, validatePcCatalogReplace,
  validateOptionResolve, validatePcCatalogVisibility,
} from "shared/DTO/pcCatalog/validation.js";
import type { WriteValidation } from "shared/domain/writeValidation.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import pcCatalogService from "./pcCatalogService.js";
import * as pcEligibilityService from "./pcEligibilityService.js";
import type { PcCatalogListQuery } from "./types.js";

const limits = PC_CATALOG_LIMITS;
const listKeys = ["campaignId", "q", "match", "kind", "source", "edition", "family", "parentId", "level", "origin", "limit", "offset"];

function whole(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new ValidationError(`${field} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

function text(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length > max) {
    throw new ValidationError(`${field} must be text of at most ${max} characters.`);
  }
  return value.trim() || undefined;
}

function oneOf<T extends string>(value: unknown, key: string, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  const found = allowed.find(entry => entry === value);
  if (found === undefined) throw new ValidationError(`Invalid ${key}.`);
  return found;
}

function viewer(req: Request, keys: string[] = ["campaignId"]) {
  if (Object.keys(req.query).some(key => !keys.includes(key))) throw new ValidationError("Unknown query parameter.");
  const campaignId = whole(req.query.campaignId, "campaignId", 1, limits.id) ?? null;
  return pcCatalogService.viewerFor((req as AuthRequest).userSession!.userDb, campaignId);
}

function idOf(req: Request): number {
  const id = whole(req.params.id, "id", 1, limits.id);
  if (id === undefined) throw new ValidationError("id is required.");
  return id;
}

function readListQuery({ query }: Request): PcCatalogListQuery {
  return {
    q: text(query.q, "q", limits.query),
    match: oneOf(query.match, "match", ["name"] as const),
    kind: oneOf(query.kind, "kind", PC_CATALOG_KINDS),
    source: text(query.source, "source", limits.source),
    edition: oneOf(query.edition, "edition", ["2014", "2024"] as const),
    family: text(query.family, "family", limits.name),
    parentId: whole(query.parentId, "parentId", 1, limits.id),
    level: whole(query.level, "level", 1, limits.level),
    origin: oneOf(query.origin, "origin", PC_CATALOG_ORIGINS),
    limit: whole(query.limit, "limit", 1, limits.pageSize) ?? limits.defaultPageSize,
    offset: whole(query.offset, "offset", 0, limits.offset) ?? 0,
  };
}

function checked<T>(result: WriteValidation<T>): T {
  if (!result.ok) throw new ValidationError("Invalid PC option input.", result.issues);
  return result.value;
}

async function listOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req, listKeys);
    res.json(await pcCatalogService.listOptions(scope, readListQuery(req)));
  } catch (error) { next(error); }
}

async function getOption(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await pcCatalogService.getOption(await viewer(req), idOf(req)));
  } catch (error) { next(error); }
}

async function getUsage(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await pcCatalogService.getUsage(await viewer(req), idOf(req)));
  } catch (error) { next(error); }
}

async function resolveOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.json(await pcCatalogService.resolveOptions(scope, checked(validateOptionResolve(req.body)).refs));
  } catch (error) { next(error); }
}

async function eligibleOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const { campaignId } = await viewer(req);
    if (campaignId === null) throw new ValidationError("campaignId is required.");
    res.json(await pcEligibilityService.eligibleOptions({ campaignId, ...checked(validatePcEligibility(req.body)) }));
  } catch (error) { next(error); }
}

async function createOption(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.status(201).json(await pcCatalogService.createOption(scope, checked(validatePcCatalogCreate(req.body))));
  } catch (error) { next(error); }
}

async function replaceOption(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.json(await pcCatalogService.replaceOption(scope, idOf(req), checked(validatePcCatalogReplace(req.body))));
  } catch (error) { next(error); }
}

async function setVisibility(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.json(await pcCatalogService.setVisibility(scope, idOf(req), checked(validatePcCatalogVisibility(req.body))));
  } catch (error) { next(error); }
}

async function getOfficial(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await pcCatalogService.getOfficial(await viewer(req), idOf(req)));
  } catch (error) { next(error); }
}

async function resetOption(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await pcCatalogService.resetOption(await viewer(req), idOf(req)));
  } catch (error) { next(error); }
}

async function duplicateOption(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.status(201).json(await pcCatalogService.duplicateOption(scope, idOf(req), checked(validatePcCatalogDuplicate(req.body === undefined ? {} : req.body))));
  } catch (error) { next(error); }
}

async function deleteOption(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req, ["campaignId", "cascade", "expected"]);
    const cascade = oneOf(req.query.cascade, "cascade", ["1"] as const) !== undefined;
    const expected = whole(req.query.expected, "expected", 1, limits.id);
    await pcCatalogService.deleteOption(scope, idOf(req), cascade, expected);
    res.status(204).end();
  } catch (error) { next(error); }
}

async function getCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await pcCatalogService.getCampaigns(await viewer(req), idOf(req)));
  } catch (error) { next(error); }
}

async function setCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await viewer(req);
    res.json(await pcCatalogService.setCampaigns(scope, idOf(req), checked(validatePcCatalogCampaigns(req.body))));
  } catch (error) { next(error); }
}

export default {
  listOptions, resolveOptions, eligibleOptions, getOption, getUsage, createOption, replaceOption, getOfficial, resetOption, duplicateOption, deleteOption, setVisibility, getCampaigns, setCampaigns,
};
