import type { BackupStatusDTO } from 'shared/DTO/dataBackup/types.js';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { backUpOriginals } from '../../api/gallery/galleryFiles.js';
import { assets } from '../../api/gallery/galleryModel.js';
import path from 'node:path';
import { dbConfig, serverConfig } from '../../config/server-config.js';
import { corePool } from '../../db.js';
import { SCHEMAS } from '../../scripts/db/createScripts.js';
import { acquireBackupLock, isTestDatabase, releaseBackupLock } from './backupModel.js';
import { backupSetPaths, listBackupSets, pruneBackupSets, removePartialSets } from './backupSets.js';
import { dumpSchemas } from './mysqldump.js';

let lastFailure: BackupStatusDTO['lastFailure'] = null;
export function lastBackupFailure() { return lastFailure; }

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SETS_KEPT = 14;
const TEST_DATABASE_PORT = 3307;
const RECHECK_MS = 60 * 60 * 1000;
/** Long enough for MySQL to notice that a restarted server's connection is gone. */
const LOCK_WAIT_SECONDS = 10;

const ending = new AbortController();
let running: Promise<unknown> = Promise.resolve();
let nextCheck: NodeJS.Timeout | undefined;

/** For the server's end: no further check, and settles once nothing of a backup under way is left. */
export async function stopBackup(): Promise<void> {
  ending.abort();
  clearTimeout(nextCheck);
  await running.catch(() => {});
}

async function hasFreshSet(directory: string, report?: (warning: string) => void): Promise<boolean> {
  const [newest] = await listBackupSets(directory, report);
  return newest !== undefined && Date.now() - newest.takenAt.getTime() <= MAX_AGE_MS;
}

/**
 * Called once when the server starts: checks now, then an hour after each check has ended, until
 * `stopBackup`. Checks therefore never overlap.
 */
export async function keepBackupsCurrent(directory = serverConfig.automaticBackupDir): Promise<void> {
  await backUpOnStart(directory);
  if (ending.signal.aborted) return;
  nextCheck = setTimeout(() => void keepBackupsCurrent(directory), RECHECK_MS).unref();
}

/**
 * One check, as made at the start and at every recheck. Backs up every schema when the newest complete
 * set is over a day old. It runs beside the server: a failure is logged and shown to GMs.
 */
export async function backUpOnStart(directory = serverConfig.automaticBackupDir): Promise<void> {
  if (dbConfig.port === TEST_DATABASE_PORT) return;
  try {
    if (await hasFreshSet(directory, console.warn)) {
      lastFailure = null;
      return;
    }
    if (await isTestDatabase(corePool)) return;
    ending.signal.throwIfAborted();
    if (await backUpIfDue(directory)) lastFailure = null;
  } catch (error) {
    if (ending.signal.aborted) {
      console.log('Automatic backup: broken off because the server ends. The next start takes it.');
      return;
    }
    lastFailure = { failedAt: new Date().toISOString(), message: failureMessage(error) };
    console.error('AUTOMATIC BACKUP FAILED. No complete set was saved. The server keeps running.', error);
  }
}

/** Returns the new set's file, or undefined when a fresh set exists or another server is taking one. */
export function backUpIfDue(directory: string): Promise<string | undefined> {
  const backup = takeTurn(directory);
  running = backup;
  return backup;
}

async function takeTurn(directory: string): Promise<string | undefined> {
  const { signal } = ending;
  const connection = await corePool.getConnection();
  // Removed after the wait: a server that stays up must not gather one for every attempt.
  let stopWaiting = (): void => {};
  try {
    signal.throwIfAborted();
    // The wait for the lock blocks its connection for longer than the server's end may take.
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = (): void => { reject(signal.reason); };
      signal.addEventListener('abort', onAbort, { once: true });
      stopWaiting = () => { signal.removeEventListener('abort', onAbort); };
    });
    if (!(await Promise.race([acquireBackupLock(connection, LOCK_WAIT_SECONDS), aborted]))) {
      console.log('Automatic backup: another server is already taking one.');
      return undefined;
    }
    // Checked under the lock: the server that held it may just have finished a set.
    if (await hasFreshSet(directory)) return undefined;
    if (await hasFreshSet(path.join(directory, 'sql-only'))) {
      try {
        await savePictures(directory, signal);
      } catch (cause) {
        if (signal.aborted) throw cause;
        throw new Error("Automatic backup: pictures still incomplete. Today's database-only dump is kept. "
          + "Trying the pictures again at the next check. " + failureMessage(cause), { cause });
      }
      // Pictures are available again. Take a new snapshot and check its own references before publishing.
    }
    return await takeBackup(directory, signal);
  } finally {
    stopWaiting();
    // The lock lives as long as its connection, so one that may still hold it never returns to the pool.
    if (signal.aborted) connection.destroy();
    else await releaseBackupLock(connection).then(() => connection.release(), () => connection.destroy());
  }
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function savePictures(directory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await backUpOriginals(await assets(corePool), path.join(directory, 'gallery-originals'), signal);
}

async function takeBackup(directory: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  await mkdir(directory, { recursive: true });
  await removePartialSets(directory);
  const { complete, partial } = backupSetPaths(directory, new Date());
  console.log(`Automatic backup: saving ${SCHEMAS.join(', ')}`);
  try {
    await dumpSchemas(dbConfig, SCHEMAS, partial, signal);
    const dump = await lstat(partial);
    if (!dump.isFile() || dump.size === 0) throw new Error('mysqldump did not produce a nonempty file.');
    // New immutable files are published before their database rows. Reading after the dump
    // covers every original referenced by it, including during concurrent imports.
    try {
      await savePictures(directory, signal);
    } catch (cause) {
      if (signal.aborted) throw cause;
      // Keep daily database history separately. While this dump is fresh we retry pictures alone.
      const fallback = path.join(directory, 'sql-only');
      const file = path.join(fallback, path.basename(complete));
      await mkdir(fallback, { recursive: true });
      await rename(partial, file);
      await pruneBackupSets(fallback, SETS_KEPT);
      throw new Error(`Gallery backup incomplete. ${failureMessage(cause)}. Saved the database alone at ${file}`, { cause });
    }
    await rename(partial, complete);
  } finally {
    await rm(partial, { force: true });
  }
  console.log(`Automatic backup: saved ${complete}`);
  try {
    await pruneBackupSets(directory, SETS_KEPT);
  } catch (error) {
    console.error('Automatic backup: old sets could not be deleted.', error);
  }
  return complete;
}
