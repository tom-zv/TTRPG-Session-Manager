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

const FUTURE_TOLERANCE_MS = 60 * 60 * 1000;
const MONTHS_KEPT = 6;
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
  try {
    const stats = await fs.lstat(file);
    if (!stats.isFile()) return { problem: 'not a regular file' };
    if (!stats.size) return { problem: 'empty file' };
    return await hasClosingLine(file, stats.size)
      ? { size: stats.size }
      : { problem: 'missing final -- Dump completed line' };
  } catch (error) {
    // Listing quietly skips a concurrent removal and reports other errors against this file.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    return { problem: `cannot read dump: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function hasClosingLine(file: string, size: number): Promise<boolean> {
  const handle = await fs.open(file, 'r');
  try {
    const tail = Buffer.alloc(Math.min(size, 256));
    const start = size - tail.length;
    const { bytesRead } = await handle.read(tail, 0, tail.length, start);
    if (bytesRead !== tail.length) throw new Error(`Could not read the end of ${file}`);
    const text = tail.toString('utf8').replace(/\r?\n$/, '');
    const line = text.lastIndexOf('\n') + 1;
    return (line > 0 || start === 0) && text.startsWith('-- Dump completed', line);
  } finally {
    await handle.close();
  }
}

/** Like manual dumps, never overwrite an existing name. The caller removes the partial in finally. */
export async function publishBackupSet(partial: string, destination: string): Promise<void> {
  const dump = await inspectDump(partial);
  if ('problem' in dump) throw new Error(`Invalid mysqldump output: ${dump.problem}.`);
  try {
    await fs.link(partial, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(code)) throw error;
    // The database lock serializes automatic writers. Even a dangling link occupies the name.
    try {
      await fs.lstat(destination);
    } catch (check) {
      if ((check as NodeJS.ErrnoException).code !== 'ENOENT') throw check;
      return fs.rename(partial, destination);
    }
    throw error;
  }
}

export async function listBackupSets(directory: string, report?: (warning: string) => void, now = new Date()): Promise<BackupSet[]> {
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
    if (takenAt.getTime() - now.getTime() > FUTURE_TOLERANCE_MS) {
      report?.(`Automatic backup: ignoring ${name} (more than an hour in the future).`);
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

/**
 * Keep each pre-drop set until a newer eligible dump is at least half as large. Newest first
 * lets a second drop stand on its own. Each extra protected set is over twice the size of
 * all more recent sets, so repeated small dumps do not accumulate.
 */
function sizeDrops(sets: BackupSet[]) {
  const protectedSets = new Set<BackupSet>();
  let warning: string | null = null;
  let largestNewer = 0;
  for (let i = 1; i < sets.length; i++) {
    largestNewer = Math.max(largestNewer, sets[i - 1].size);
    if (sets[i].size <= largestNewer * 2) continue;
    protectedSets.add(sets[i]);
    // Count from the first surviving small dump. The preceding backup may predate a long shutdown.
    if (!warning && monthOf(sets[0]) - monthOf(sets[i - 1]) < MONTHS_KEPT) {
      const change = i === 1
        ? 'The newest backup is under half the size of the one before.'
        : 'Backups are still under half their earlier size.';
      warning = `${change} The backup just before the drop is protected. Check the database.`;
    }
  }
  return { protectedSets, warning };
}

function monthOf(set: BackupSet): number {
  return set.takenAt.getUTCFullYear() * 12 + set.takenAt.getUTCMonth();
}

/** Both directories keep daily history plus the last set in each of the six preceding UTC months. */
export async function pruneBackupSets(directory: string, keep: number): Promise<string[]> {
  const sets = await listBackupSets(directory);
  const { protectedSets, warning } = sizeDrops(sets);
  if (warning) console.warn(`Automatic backup: ${warning}`);
  const old: string[] = [];
  for (let i = Math.max(1, keep); i < sets.length; i++) {
    if (protectedSets.has(sets[i])) continue;
    const month = monthOf(sets[i]);
    if (monthOf(sets[0]) - month <= MONTHS_KEPT && month !== monthOf(sets[i - 1])) continue;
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

export async function backupHistory(directory: string, report?: (warning: string) => void, now = new Date()) {
  const complete = await listBackupSets(directory, report, now);
  const fallback = await listBackupSets(path.join(directory, 'sql-only'), report, now);
  const newest = complete[0];
  const sqlOnly = fallback[0] && (!newest || fallback[0].takenAt > newest.takenAt) ? fallback[0] : undefined;
  return { newest, sqlOnly, warning: sizeDrops(complete).warning ?? (sqlOnly ? sizeDrops(fallback).warning : null) };
}

export async function backupStatus(directory: string, now = new Date()): Promise<string> {
  const warnings: string[] = [];
  const { newest, sqlOnly, warning } = await backupHistory(directory, message => warnings.push(message), now);
  if (warning) warnings.push(warning);
  if (sqlOnly) {
    warnings.push(`Gallery backup incomplete. The latest database-only dump is ${sqlOnly.file}.`);
  }
  const summary = newest
    ? `Automatic backup: newest complete set is ${formatAge(newest.takenAt, now)} old (${newest.file}). SQL contents unchecked.`
    : 'Automatic backup: no complete set found. The server takes one when it starts.';
  return [...warnings, summary].join('\n');
}
