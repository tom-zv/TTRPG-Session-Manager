import fs, { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * One automatic backup set: a single dump of every schema from one snapshot, so references between
 * schemas always match. A set gets its final name only once the whole dump is on disk.
 */
export interface BackupSet {
  file: string;
  takenAt: Date;
  size: number;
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

/** Inspect only the tail, even for a very large dump. A footer does not guarantee restorable SQL. */
async function inspectDump(file: string): Promise<{ size: number } | { problem: string }> {
  const stats = await fs.lstat(file);
  if (!stats.isFile()) return { problem: 'not a regular file' };
  if (!stats.size) return { problem: 'empty file' };
  const handle = await fs.open(file, 'r');
  try {
    const tail = Buffer.alloc(Math.min(stats.size, 256));
    const start = stats.size - tail.length;
    const { bytesRead } = await handle.read(tail, 0, tail.length, start);
    if (bytesRead !== tail.length) throw new Error(`Could not read the end of ${file}`);
    const text = tail.toString('utf8').replace(/\r?\n$/, '');
    const line = text.lastIndexOf('\n') + 1;
    if ((line === 0 && start > 0) || !text.startsWith('-- Dump completed', line)) {
      return { problem: 'missing final -- Dump completed line' };
    }
    return { size: stats.size };
  } finally {
    await handle.close();
  }
}

/** Like manual dumps, never overwrite an existing name. The caller removes the partial in finally. */
export async function publishBackupSet(partial: string, destination: string): Promise<void> {
  const dump = await inspectDump(partial);
  if ('problem' in dump) throw new Error(`Invalid mysqldump output: ${dump.problem}.`);
  await fs.link(partial, destination);
}

export async function listBackupSets(directory: string, report?: (warning: string) => void): Promise<BackupSet[]> {
  const sets: BackupSet[] = [];
  for (const name of await fileNames(directory)) {
    const match = SET_NAME.exec(name);
    if (!match) continue;
    const [, date, hours, minutes, seconds] = match;
    const file = path.join(directory, name);
    const takenAt = new Date(`${date}T${hours}:${minutes}:${seconds}Z`);
    // Date normalizes some impossible timestamps, including February 30 and hour 24.
    if (!Number.isFinite(takenAt.getTime()) || backupSetPaths(directory, takenAt).complete !== file) {
      report?.(`Automatic backup: ignoring ${name} (invalid timestamp).`);
      continue;
    }
    try {
      const dump = await inspectDump(file);
      if ('problem' in dump) {
        report?.(`Automatic backup: ignoring ${name} (${dump.problem}).`);
        continue;
      }
      sets.push({ file, takenAt, size: dump.size });
    } catch (error) {
      // A concurrent prune can remove a set during inspection.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  return sets.sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());
}

/** Replay oldest first so restarts and further small dumps cannot erase the pre-drop baseline. */
function sizeWarning(sets: BackupSet[]): string | null {
  let baseline = sets.at(-1);
  if (!baseline) return null;
  for (let i = sets.length - 2; i >= 0; i--) {
    if (sets[i].size * 2 >= baseline.size) baseline = sets[i];
  }
  if (baseline === sets[0]) return null;
  return baseline === sets[1]
    ? 'The newest backup is under half the size of the one before. Older sets are kept. Check the database.'
    : 'Backups are still under half their earlier size. Older sets are kept. Check the database.';
}

function monthOf(set: BackupSet): number {
  return set.takenAt.getUTCFullYear() * 12 + set.takenAt.getUTCMonth();
}

/** Both directories keep daily history plus the last set in each of the six preceding UTC months. */
export async function pruneBackupSets(directory: string, keep: number): Promise<string[]> {
  const sets = await listBackupSets(directory);
  const warning = sizeWarning(sets);
  if (warning) {
    console.warn(`Automatic backup: ${warning}`);
    return [];
  }
  const old: string[] = [];
  for (let i = Math.max(1, keep); i < sets.length; i++) {
    const month = monthOf(sets[i]);
    if (monthOf(sets[0]) - month <= 6 && month !== monthOf(sets[i - 1])) continue;
    old.push(sets[i].file);
  }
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

export async function backupHistory(directory: string, report?: (warning: string) => void) {
  const complete = await listBackupSets(directory, report);
  const fallback = await listBackupSets(path.join(directory, 'sql-only'), report);
  const newest = complete[0];
  const sqlOnly = fallback[0] && (!newest || fallback[0].takenAt > newest.takenAt) ? fallback[0] : undefined;
  return { newest, sqlOnly, warning: sizeWarning(complete) ?? (sqlOnly ? sizeWarning(fallback) : null) };
}

export async function backupStatus(directory: string, now = new Date()): Promise<string> {
  const warnings: string[] = [];
  const { newest, sqlOnly, warning } = await backupHistory(directory, message => warnings.push(message));
  if (warning) warnings.push(warning);
  if (sqlOnly) {
    warnings.push(`Gallery backup incomplete. The latest database-only dump is ${sqlOnly.file}.`);
  }
  const summary = newest
    ? `Automatic backup: newest complete set is ${formatAge(newest.takenAt, now)} old (${newest.file}). SQL contents unchecked.`
    : 'Automatic backup: no complete set found. The server takes one when it starts.';
  return [...warnings, summary].join('\n');
}
