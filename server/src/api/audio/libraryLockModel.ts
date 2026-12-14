import type { RowDataPacket } from "mysql2";
import { audioPool } from "../../db.js";
import { HttpError } from "../HttpErrors.js";

const LIBRARY_LOCK = "ttrpg_audio_library";
const LIBRARY_LOCK_TIMEOUT_SECONDS = 60;

/**
 * Run `task` while holding the audio library lock, a MySQL named lock on one dedicated `audioPool`
 * connection. A named lock is shared by every process and thread on the database, so it also
 * serializes the download workers, which have their own module graph and pool.
 *
 * Only entry points take it (scan, upload publish + insert, rename/move/delete, the publish + insert
 * of a download): it is not re-entrant, and a holder that called another holder would wait for
 * itself until the timeout. Example of the failure it prevents: a scan lists `x.mp3` that a
 * download has linked but not yet inserted, inserts its own row, and the download's row becomes a
 * duplicate.
 *
 * @throws HttpError 503 when the lock is not free within `timeoutSeconds`.
 */
export async function withLibraryLock<T>(
  task: () => Promise<T>,
  { timeoutSeconds = LIBRARY_LOCK_TIMEOUT_SECONDS }: { timeoutSeconds?: number } = {},
): Promise<T> {
  const connection = await audioPool.getConnection();
  // A connection whose lock state is unknown is closed instead of reused: closing the session
  // releases any lock it still holds.
  let reusable = false;
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(?, ?) AS acquired", [LIBRARY_LOCK, timeoutSeconds],
    );
    // 0: timed out; NULL: an error such as the waiting thread being killed.
    if (rows[0]?.acquired !== 1) {
      reusable = true;
      throw new HttpError(503, "The audio library is busy");
    }
    try {
      return await task();
    } finally {
      // The task's own result or error wins; a failed release is repaired by closing the session.
      try {
        await connection.query("SELECT RELEASE_LOCK(?)", [LIBRARY_LOCK]);
        reusable = true;
      } catch (error) {
        console.warn("Unable to release the audio library lock; closing its connection:", error);
      }
    }
  } finally {
    if (reusable) connection.release();
    else connection.destroy();
  }
}

export default { withLibraryLock };
