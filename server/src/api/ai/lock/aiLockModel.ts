import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type { AiDeviceDB, AiLockDB, AiUnlockDB } from "./types.js";

type Row<T> = T & RowDataPacket;
const DEVICE_COLUMNS = "id, user_id, label, failed_tries, closed_until, added_at, last_used_at, trusted_until";

export async function findLock(db: SqlExecutor, userId: number): Promise<AiLockDB | null> {
  const [rows] = await db.execute<Row<AiLockDB>[]>("SELECT * FROM core.ai_locks WHERE user_id = ?", [userId]);
  return rows[0] ?? null;
}

/** The lock, held until the caller's transaction ends: tries of one GM are judged one after another. */
export async function holdLock(db: SqlExecutor, userId: number): Promise<AiLockDB | null> {
  const [rows] = await db.execute<Row<AiLockDB>[]>("SELECT * FROM core.ai_locks WHERE user_id = ? FOR UPDATE", [userId]);
  return rows[0] ?? null;
}

export async function insertLock(
  db: SqlExecutor, lock: Pick<AiLockDB, "user_id" | "password_hash" | "code_secret" | "last_code_step">,
): Promise<void> {
  await db.execute("INSERT INTO core.ai_locks (user_id, password_hash, code_secret, last_code_step) VALUES (?, ?, ?, ?)",
    [lock.user_id, lock.password_hash, lock.code_secret, lock.last_code_step]);
}

/** Its devices and unlocks go with it. */
export async function deleteLock(db: SqlExecutor, userId: number): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>("DELETE FROM core.ai_locks WHERE user_id = ?", [userId]);
  return result.affectedRows > 0;
}

export async function setLastCodeStep(db: SqlExecutor, userId: number, step: number): Promise<void> {
  await db.execute("UPDATE core.ai_locks SET last_code_step = ? WHERE user_id = ?", [step, userId]);
}

/** Records the tries of one device, or with null those of the browsers without one. */
export async function setTries(
  db: SqlExecutor, userId: number, deviceId: number | null, failedTries: number, closedUntil: Date | null,
): Promise<void> {
  if (deviceId === null) {
    await db.execute("UPDATE core.ai_locks SET failed_tries = ?, closed_until = ? WHERE user_id = ?", [failedTries, closedUntil, userId]);
  } else {
    await db.execute("UPDATE core.ai_devices SET failed_tries = ?, closed_until = ? WHERE id = ? AND user_id = ?",
      [failedTries, closedUntil, deviceId, userId]);
  }
}

/** The GM's device with this secret, still trusted at `now`. */
export async function findDevice(db: SqlExecutor, userId: number, secretHash: string, now: Date): Promise<AiDeviceDB | null> {
  const [rows] = await db.execute<Row<AiDeviceDB>[]>(
    `SELECT ${DEVICE_COLUMNS} FROM core.ai_devices WHERE secret_hash = ? AND user_id = ? AND trusted_until > ?`, [secretHash, userId, now]);
  return rows[0] ?? null;
}

export async function listDevices(db: SqlExecutor, userId: number, now: Date): Promise<AiDeviceDB[]> {
  const [rows] = await db.execute<Row<AiDeviceDB>[]>(
    `SELECT ${DEVICE_COLUMNS} FROM core.ai_devices WHERE user_id = ? AND trusted_until > ? ORDER BY last_used_at DESC, id DESC`, [userId, now]);
  return rows;
}

export async function insertDevice(
  db: SqlExecutor, device: { userId: number; secretHash: string; label: string; now: Date; trustedUntil: Date },
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    "INSERT INTO core.ai_devices (user_id, secret_hash, label, added_at, last_used_at, trusted_until) VALUES (?, ?, ?, ?, ?, ?)",
    [device.userId, device.secretHash, device.label, device.now, device.now, device.trustedUntil]);
  return result.insertId;
}

export async function touchDevice(db: SqlExecutor, deviceId: number, now: Date): Promise<void> {
  await db.execute("UPDATE core.ai_devices SET last_used_at = ? WHERE id = ?", [now, deviceId]);
}

export async function deleteDevice(db: SqlExecutor, userId: number, deviceId: number): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>("DELETE FROM core.ai_devices WHERE id = ? AND user_id = ?", [deviceId, userId]);
  return result.affectedRows > 0;
}

export async function deleteEndedDevices(db: SqlExecutor, userId: number, now: Date): Promise<void> {
  await db.execute("DELETE FROM core.ai_devices WHERE user_id = ? AND trusted_until <= ?", [userId, now]);
}

export async function findUnlock(db: SqlExecutor, sessionToken: string): Promise<AiUnlockDB | null> {
  const [rows] = await db.execute<Row<AiUnlockDB>[]>(
    "SELECT device_id, unlocked_until FROM core.ai_unlocks WHERE session_token = ?", [sessionToken]);
  return rows[0] ?? null;
}

export async function putUnlock(db: SqlExecutor, sessionToken: string, deviceId: number, until: Date): Promise<void> {
  await db.execute(
    `INSERT INTO core.ai_unlocks (session_token, device_id, unlocked_until) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE device_id = VALUES(device_id), unlocked_until = VALUES(unlocked_until)`,
    [sessionToken, deviceId, until]);
}

export async function deleteUnlock(db: SqlExecutor, sessionToken: string): Promise<void> {
  await db.execute("DELETE FROM core.ai_unlocks WHERE session_token = ?", [sessionToken]);
}

export async function deleteUserUnlocks(db: SqlExecutor, userId: number): Promise<void> {
  await db.execute(
    "DELETE u FROM core.ai_unlocks u JOIN core.sessions s ON s.token = u.session_token WHERE s.user_id = ?", [userId]);
}

export default {
  findLock, holdLock, insertLock, deleteLock, setLastCodeStep, setTries,
  findDevice, listDevices, insertDevice, touchDevice, deleteDevice, deleteEndedDevices,
  findUnlock, putUnlock, deleteUnlock, deleteUserUnlocks,
};
