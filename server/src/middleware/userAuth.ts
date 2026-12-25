import { Request, Response, NextFunction } from "express";
import { rememberAddress } from "src/api/auth/loginGuard.js";
import { setMediaCookies } from "src/api/auth/mediaCookies.js";
import { authenticateSession } from "src/api/auth/sessions.js";
import { UserSessionDB } from "src/api/auth/types.js";
import { HttpError, UnauthorizedError } from "src/api/HttpErrors.js";

export interface AuthRequest extends Request {
  userSession?: UserSessionDB
}

export function requireGm(req: Request, _res: Response, next: NextFunction): void {
  if (!(req as AuthRequest).userSession?.userDb.is_gm) {
    next(new HttpError(403, "Only GMs can do this"));
    return;
  }
  next();
}

/**
 * Middleware to authenticate users using DB-stored tokens.
 * @param options Optional: require authentication or just check it.
 */
export function userAuth(options: { optional?: boolean } = {}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authReq = req as AuthRequest;

    const authHeader = req.header("Authorization") || "";
    // The header alone: the cookies for sounds and pictures must never open the API.
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : undefined;

    if (!token) {
      if (options.optional) return next();
      throw new UnauthorizedError("Authentication required");
    }

    const userSession = await authenticateSession(token);
    if (!userSession) {
      if (options.optional) return next();
      throw new UnauthorizedError("Authentication failed");
    }

    authReq.userSession = userSession;
    if (userSession.renewed) setMediaCookies(res, userSession);
    rememberAddress(userSession.userDb.id, req.ip);

    return next();
  };
};
