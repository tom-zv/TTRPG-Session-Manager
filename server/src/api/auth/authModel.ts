import { RowDataPacket, ResultSetHeader } from "mysql2";
import { corePool, isDuplicateEntryError, type SqlExecutor } from "src/db.js";
import { SessionDB } from "./types.js";
import { UserRow } from "../users/userModel.js";
import { UserDB } from "../users/types.js";


type SessionRow = SessionDB & RowDataPacket;
type userSessionRow = SessionRow & UserRow;
type SessionRoleRow = Pick<SessionDB, "expires_at"> & Pick<UserDB, "is_gm"> & RowDataPacket;

export async function getSessionByToken(token: string, db: SqlExecutor = corePool): Promise<SessionDB | null> {
  const query = "SELECT * FROM core.sessions WHERE token = ?";

  const [rows] = await db.execute<SessionRow[]>(query, [token]);
  return rows[0] ?? null;
}

export async function getUserByToken(token: string): Promise<UserDB | null> {
  const query = `SELECT u.*
                 FROM users u
                 join sessions s on u.id = s.user_id
                 WHERE s.token = ?`

  const [rows] = await corePool.execute<userSessionRow[]>(query, [token]);
  return rows[0] ?? null;
}

async function getSessionRole(token: string): Promise<SessionRoleRow | undefined> {
  const [rows] = await corePool.execute<SessionRoleRow[]>(
    "SELECT s.expires_at, u.is_gm FROM core.sessions s JOIN core.users u ON u.id = s.user_id WHERE s.token = ?", [token],
  );
  return rows[0];
}

async function createSession(
  token: string,
  user_id: number,
  expires_at: Date,
  db: SqlExecutor = corePool,
): Promise<number> {
  const query = `
    INSERT INTO core.sessions (token, user_id, expires_at)
    VALUES (?, ?, ?)
  `;

  try {
    const [result] = await db.execute<ResultSetHeader>(
      query,
      [token, user_id, expires_at]
    );

    if (result.affectedRows !== 1) {
      throw new Error('Failed to create session');
    }

    return result.affectedRows;

  } catch (err) {
    if (isDuplicateEntryError(err)) {
      throw new Error('Session token collision — please retry');
    }
    throw new Error('Database error creating session');
  }
}

async function deleteSession(token: string): Promise<void> {
  const query = "DELETE FROM sessions WHERE token = ?";
  
  try {
    const [result] = await corePool.execute<ResultSetHeader>(query, [token]);
    
    if (result.affectedRows === 0) {
      throw new Error('Session not found');
    }

  } catch {
    throw new Error('Database error deleting session');
  }
}

/** Removes a session past its end. No row is fine: a page sends many requests at once, and one was first. */
async function removeEndedSession(token: string): Promise<void> {
  await corePool.execute("DELETE FROM sessions WHERE token = ?", [token]);
}

async function setSessionEnd(token: string, end: Date): Promise<void> {
  await corePool.execute("UPDATE sessions SET expires_at = ? WHERE token = ?", [end, token]);
}

/** Ends the user's sessions, all but `exceptToken` when it is given. */
async function deleteUserSessions(db: SqlExecutor, userId: number, exceptToken?: string): Promise<void> {
  if (exceptToken === undefined) await db.execute("DELETE FROM core.sessions WHERE user_id = ?", [userId]);
  else await db.execute("DELETE FROM core.sessions WHERE user_id = ? AND token <> ?", [userId, exceptToken]);
}

export default {
  getSessionByToken,
  getUserByToken,
  getSessionRole,
  createSession,
  deleteSession,
  removeEndedSession,
  setSessionEnd,
  deleteUserSessions
};

