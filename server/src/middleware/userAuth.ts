import { Request, Response, NextFunction } from "express";
import { rememberAddress } from "src/api/auth/loginGuard.js";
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
  return async (req: Request, _res: Response, next: NextFunction) => {
    const authReq = req as AuthRequest;

    const authHeader = req.header("Authorization") || "";
    const tokenFromHeader = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : undefined;

    const token = tokenFromHeader || req.cookies?.sessionToken;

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
    rememberAddress(userSession.userDb.id, req.ip);

    return next();
  };
};
