import { RowDataPacket, ResultSetHeader } from "mysql2";
import { UserDB } from "./types.js";
import { corePool, type SqlExecutor } from "src/db.js";
import { type UserPreferences, type UserPreferencesPatch, mergeUserPreferences } from "shared/domain/users/preferences.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import { playViewsProblem } from "shared/domain/users/playViews.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";


type DbRow<T> = T & RowDataPacket;
export type UserRow = DbRow<UserDB>;

export async function getUserById(id: number, db: SqlExecutor = corePool): Promise<UserDB | null> {
  const query = "SELECT * FROM core.users WHERE id = ?";

  const [rows] = await db.execute<UserRow[]>(query, [id]);

  return rows[0] ?? null;
}

export async function getAllUsers(): Promise<UserDB[]> {
  const [rows] = await corePool.execute<UserRow[]>("SELECT * FROM users ORDER BY username");
  return rows;
}

export async function getUserByUsername(
  username: string
): Promise<UserDB | null> {
  const query = "SELECT * FROM users WHERE username = ?";

  const [rows] = await corePool.execute<UserRow[]>(query, [username]);
  
  return rows[0] ?? null;
}

export async function insertUserRecord(
  username: string,
  password_hash: string,
  email: string,
  isGM: boolean,
  db: SqlExecutor = corePool,
) {
  const query =
    "INSERT INTO core.users (username, password_hash, email, is_gm) VALUES (?, ?, ?, ?)";

  const [rows] = await db.execute<ResultSetHeader>(query, [
    username,
    password_hash,
    email,
    isGM,
  ]);

  return rows.insertId;
}

export async function updateLastLogin(userId: number, db: SqlExecutor = corePool) {
  const query = "UPDATE core.users SET last_login = CURRENT_TIMESTAMP WHERE id = ?";
  await db.execute(query, [userId]);
}

/** The user, locked until the caller's transaction ends. */
export async function lockUserById(db: SqlExecutor, id: number): Promise<UserDB | null> {
  const [rows] = await db.execute<UserRow[]>("SELECT * FROM core.users WHERE id = ? FOR UPDATE", [id]);
  return rows[0] ?? null;
}

export async function updatePasswordHash(db: SqlExecutor, id: number, passwordHash: string): Promise<void> {
  await db.execute("UPDATE core.users SET password_hash = ? WHERE id = ?", [passwordHash, id]);
}

export default {
  getPreferences,
  patchPreferences,
  getUserById,
  getAllUsers,
  getUserByUsername,
  insertUserRecord,
  updateLastLogin,
  lockUserById,
  updatePasswordHash,
};

export async function getPreferences(userId: number): Promise<UserPreferences> {
  const user = await getUserById(userId);
  if (!user) throw new NotFoundError("User not found");
  return readJsonObjectColumn(user.preferences) as UserPreferences;
}

/** `alongside` runs in the same transaction, for what must change with the preferences or not at all. */
export async function patchPreferences(
  userId: number, patch: UserPreferencesPatch, alongside?: (db: SqlExecutor) => Promise<void>,
): Promise<UserPreferences> {
  const connection = await corePool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute<RowDataPacket[]>(
      "SELECT preferences FROM core.users WHERE id = ? FOR UPDATE", [userId],
    );
    if (!rows[0]) throw new NotFoundError("User not found");
    const preferences = mergeUserPreferences(readJsonObjectColumn(rows[0].preferences) as UserPreferences, patch);
    const problem = patch.playViews && playViewsProblem(preferences.playViews ?? {});
    if (problem) throw new ValidationError(problem);
    await connection.execute("UPDATE core.users SET preferences = ? WHERE id = ?", [JSON.stringify(preferences), userId]);
    await alongside?.(connection);
    await connection.commit();
    return preferences;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
