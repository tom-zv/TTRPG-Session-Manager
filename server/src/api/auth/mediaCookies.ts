import type { Request, Response } from "express";
import type { UserSessionDB } from "./types.js";

// The audio player and cover images cannot send a bearer header. Only the GM audio routes read this cookie.
const options = (secure: boolean) => ({ httpOnly: true, sameSite: "strict", secure, path: "/audio" } as const);

/**
 * A cookie belongs to the host, whatever the port and scheme. A browser refuses to replace a `Secure` one over plain
 * HTTP, so the same PC reached both ways needs a name for each.
 */
const cookieName = (secure: boolean) => secure ? "__Secure-ttrpg-media" : "ttrpg-media";

/** Gives the browser what this session may load, in place of what an earlier one left. Only a GM loads sounds. */
export function setMediaCookies(res: Response, { sessionDb, userDb }: UserSessionDB): void {
  const { secure } = res.req;
  if (!userDb.is_gm) return clearMediaCookies(res);
  res.cookie(cookieName(secure), sessionDb.token, { ...options(secure), expires: new Date(sessionDb.expires_at) });
}

export function clearMediaCookies(res: Response): void {
  const { secure } = res.req;
  res.clearCookie(cookieName(secure), options(secure));
}

/** Read by hand, like the AI lock's: the app has no cookie parser. */
export function readMediaToken(req: Request): string | undefined {
  const start = `${cookieName(req.secure)}=`;
  return req.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(start))?.slice(start.length);
}
