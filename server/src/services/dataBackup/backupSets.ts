import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * One automatic backup set: a single dump of every schema from one snapshot, so references between
 * schemas always match. A set gets its final name only once the whole dump is on disk.
 */
export interface BackupSet {
  file: string;
  takenAt: Date;
}

const SET_NAME = /^auto-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.sql$/;
const PARTIAL_NAME = /^auto-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.sql\.partial$/;

export function backupSetPaths(directory: string, takenAt: Date): { complete: string; partial: string } {
  const timestamp = takenAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const complete = path.join(directory, `auto-backup-${timestamp}.sql`);
  return { complete, partial: `${complete}.partial` };
}

async function fileNames(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** The complete sets in `directory`, newest first. Other files there are ignored. */
export async function listBackupSets(directory: string): Promise<BackupSet[]> {
  const sets: BackupSet[] = [];
  for (const name of await fileNames(directory)) {
    const match = SET_NAME.exec(name);
    if (!match) continue;
    const [, date, hours, minutes, seconds] = match;
    sets.push({ file: path.join(directory, name), takenAt: new Date(`${date}T${hours}:${minutes}:${seconds}Z`) });
  }
  return sets.sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());
}

/** Deletes complete sets past the newest `keep`. Returns the deleted files. */
export async function pruneBackupSets(directory: string, keep: number): Promise<string[]> {
  const old = (await listBackupSets(directory)).slice(keep).map(set => set.file);
  for (const file of old) await rm(file);
  return old;
}

/** Deletes dumps that were cut off. Only call it while no backup is running. */
export async function removePartialSets(directory: string): Promise<void> {
  for (const name of await fileNames(directory)) {
    if (PARTIAL_NAME.test(name)) await rm(path.join(directory, name));
  }
}

/** For example "40 minutes", "5 hours" or "3 days". */
export function formatAge(takenAt: Date, now = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - takenAt.getTime()) / 60_000));
  const [count, unit] = minutes < 60 ? [minutes, 'minute']
    : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour']
    : [Math.floor(minutes / (24 * 60)), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}
