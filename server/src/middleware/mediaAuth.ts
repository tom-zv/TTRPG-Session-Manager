import type { NextFunction, Request, Response } from "express";
import { readMediaToken } from "src/api/auth/mediaCookies.js";
import { readSessionRole } from "src/api/auth/sessions.js";
import { HttpError, UnauthorizedError } from "src/api/HttpErrors.js";

/**
 * Stands before a folder of files and decides before the file is looked for, so a refusal does not say whether it
 * exists. The session is read on every request: one that ended, or a GM who is none any more, is refused at once.
 */
export function mediaAuth(options: { gmOnly?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const token = readMediaToken(req);
    const role = token ? await readSessionRole(token) : null;
    if (!role) throw new UnauthorizedError("Authentication required");
    if (options.gmOnly && !role.isGm) throw new HttpError(403, "Only GMs can do this");
    next();
  };
}
