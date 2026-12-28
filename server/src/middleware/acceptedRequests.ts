import type { Request, RequestHandler, Response } from "express";
import { HttpError } from "../api/HttpErrors.js";
import { isServerEnding, SERVER_ENDING } from "../serverEnding.js";

/** The requests this server has taken and may still be working on. */
const accepted = new Map<Response, Request>();

/** Whether the server's end waits for it. */
function isUnderWay(req: Request, res: Response): boolean {
  const isRead = req.method === "GET" || req.method === "HEAD";
  // The handler of a write goes on when its client left, and still ends the answer nobody gets.
  if (res.closed) return !isRead && !res.writableEnded;
  // A sound or a picture can take as long as somebody listens.
  return !(isRead && res.headersSent && !res.writableEnded);
}

/** Keeps account of the requests under way and, once the server is ending, refuses new ones. */
export const acceptRequest: RequestHandler = (req, res, next) => {
  if (isServerEnding()) {
    // A connection that was open before the end is not kept for more.
    res.set("Connection", "close");
    return next(new HttpError(503, SERVER_ENDING));
  }
  for (const [old, request] of accepted) if (old.closed && !isUnderWay(request, old)) accepted.delete(old);
  accepted.set(res, req);
  res.once("close", () => { if (!isUnderWay(req, res)) accepted.delete(res); });
  next();
};

export const hasRequestsUnderWay = (): boolean => [...accepted].some(([res, req]) => isUnderWay(req, res));
