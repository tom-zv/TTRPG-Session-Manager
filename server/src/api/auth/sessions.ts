import authModel from "./authModel.js";
import type { UserSessionDB } from "./types.js";

const DAY_MS = 86_400_000;
const GM_SESSION_MS = 30 * DAY_MS;

/** When a session that starts, or is renewed, now ends. A player's is effectively indefinite. */
export function sessionEnd(isGm: boolean): Date {
  if (isGm) return new Date(Date.now() + GM_SESSION_MS);
  const end = new Date();
  end.setFullYear(end.getFullYear() + 10);
  return end;
}

/**
 * The live session of a token with its user, or null. HTTP and the sockets both ask here, so a
 * session means the same to them.
 *
 * Use renews a GM's session, at most once a day. A GM session from before they were shortened, and
 * one of a player made GM, still has years left: it is cut to the same 30 days.
 */
export async function authenticateSession(token: string): Promise<UserSessionDB | null> {
  const sessionDb = await authModel.getSessionByToken(token);
  if (!sessionDb) return null;

  const left = new Date(sessionDb.expires_at).getTime() - Date.now();
  if (left < 0) {
    await authModel.removeEndedSession(token);
    return null;
  }

  const userDb = await authModel.getUserByToken(token);
  if (!userDb) return null;

  // A minute of slack: the column rounds to whole seconds.
  if (userDb.is_gm && (left < GM_SESSION_MS - DAY_MS || left > GM_SESSION_MS + 60_000)) {
    const end = sessionEnd(true);
    await authModel.setSessionEnd(token, end);
    sessionDb.expires_at = end.toISOString();
    return { sessionDb, userDb, renewed: true };
  }
  return { sessionDb, userDb };
}

/**
 * Whose live session a token is, for the files behind `/audio` and `/images`. One query and no renewal: seeking in a
 * track asks many times at once.
 */
export async function readSessionRole(token: string): Promise<{ isGm: boolean } | null> {
  const session = await authModel.getSessionRole(token);
  if (!session || new Date(session.expires_at).getTime() < Date.now()) return null;
  return { isGm: Boolean(session.is_gm) };
}
