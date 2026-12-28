import type { Request, RequestHandler } from "express";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { isCompendiumId } from "shared/domain/compendiumScope.js";
import { HttpError, ValidationError } from "../HttpErrors.js";
import { viewerFor, type CompendiumViewer } from "./compendiumScope.js";

export function compendiumJson(parse: RequestHandler, message: string): RequestHandler {
  return (req, res, next) => {
    parse(req, res, (error?: unknown) => {
      if (error && typeof error === "object" && "status" in error
        && typeof error.status === "number" && error.status >= 400 && error.status < 500) {
        next(new HttpError(error.status, message));
        return;
      }
      next(error);
    });
  };
}

export async function viewerOf(req: Request): Promise<CompendiumViewer> {
  const user = (req as AuthRequest).userSession!.userDb;
  const raw = req.query.campaignId;
  if (raw === undefined) return viewerFor(user, null);
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!isCompendiumId(id)) throw new ValidationError("campaignId must be a campaign ID.");
  return viewerFor(user, id);
}

export function readDuplicateBody(
  body: unknown,
  limits: { name: number; source: number },
): { name?: string; source?: string } {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) throw new ValidationError("The duplicate body must be an object.");
  const { name, source } = body as Record<string, unknown>;
  const text = (value: unknown, field: string, max: number): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim() || [...value.trim()].length > max) {
      throw new ValidationError(`${field} must be 1 to ${max} characters.`);
    }
    return value.trim();
  };
  return { name: text(name, "name", limits.name), source: text(source, "source", limits.source) };
}
