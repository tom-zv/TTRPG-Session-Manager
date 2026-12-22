import type { RowDataPacket } from 'mysql2/promise';
import type { SqlExecutor } from '../../db.js';

const BACKUP_LOCK = 'ttrpg_automatic_backup';

/** True for the disposable test database, which carries a marker schema. */
export async function isTestDatabase(executor: SqlExecutor): Promise<boolean> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'ttrpg_test_marker'");
  return rows.length > 0;
}

/**
 * Takes the lock that allows one automatic backup at a time on this database server. It belongs to
 * the connection, so MySQL frees it when the process holding it stops for any reason.
 */
export async function acquireBackupLock(connection: SqlExecutor, waitSeconds: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT GET_LOCK(?, ?) AS acquired', [BACKUP_LOCK, waitSeconds]);
  return rows[0].acquired === 1;
}

export async function releaseBackupLock(connection: SqlExecutor): Promise<void> {
  await connection.execute('SELECT RELEASE_LOCK(?)', [BACKUP_LOCK]);
}
