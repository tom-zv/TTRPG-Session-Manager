import type { Request, Response } from "express";
import type { UserSessionDB } from "./types.js";

/**
 * `<img>` and the audio player cannot send the sign-in header, so the browser also keeps the session token in
 * a cookie for each folder with files. Only `mediaAuth` reads them: the API accepts the header alone.
 */
const FOLDERS = ["/audio", "/images"] as const;

/**
 * A cookie belongs to the host, whatever the port and scheme. A browser refuses to replace a `Secure` one over plain
 * HTTP, so the same PC reached both ways needs a name for each.
 */
const cookieName = (secure: boolean) => secure ? "__Secure-ttrpg-media" : "ttrpg-media";

/** Gives the browser what this session may load, in place of what an earlier one left. Only a GM loads sounds. */
export function setMediaCookies(res: Response, { sessionDb, userDb }: UserSessionDB): void {
  const { secure } = res.req;
  for (const path of FOLDERS) {
    const options = { httpOnly: true, sameSite: "strict", secure, path } as const;
    if (path === "/audio" && !userDb.is_gm) res.clearCookie(cookieName(secure), options);
    else res.cookie(cookieName(secure), sessionDb.token, { ...options, expires: new Date(sessionDb.expires_at) });
  }
}

export function clearMediaCookies(res: Response): void {
  const { secure } = res.req;
  for (const path of FOLDERS) res.clearCookie(cookieName(secure), { httpOnly: true, sameSite: "strict", secure, path });
}

/** Read by hand, like the AI lock's: the app has no cookie parser. */
export function readMediaToken(req: Request): string | undefined {
  const start = `${cookieName(req.secure)}=`;
  return req.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(start))?.slice(start.length);
}
