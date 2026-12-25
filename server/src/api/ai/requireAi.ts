import type { NextFunction, Request, Response } from "express";
import { UnauthorizedError } from "src/api/HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import aiLockService, { type AiCaller } from "./lock/aiLockService.js";

/** The caller of a request that passed `userAuth`. */
export function aiCaller(req: Request): AiCaller {
  const { userSession } = req as AuthRequest;
  if (!userSession) throw new UnauthorizedError("Authentication required");
  return { user: userSession.userDb, sessionToken: userSession.sessionDb.token, headers: req.headers, peer: req.socket.remoteAddress };
}

/**
 * The door of everything built on AI: a GM, on an allowed way in, with the switch on and this session
 * unlocked on this browser. After `userAuth`. A GM's 403 names the missing step in `details.aiStep`.
 */
export async function requireAi(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    await aiLockService.assertOpen(aiCaller(req));
    next();
  } catch (err) {
    next(err);
  }
}
