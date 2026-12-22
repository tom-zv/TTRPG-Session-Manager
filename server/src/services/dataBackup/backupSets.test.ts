import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { backupSetPaths, listBackupSets, pruneBackupSets } from './backupSets.js';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'ttrpg-backups-')); });
afterEach(() => rm(directory, { recursive: true, force: true }));

const day = (date: number) => new Date(Date.UTC(2026, 11, date, 3, 20, 11));

test('pruning keeps the newest sets and leaves every other file alone', async () => {
  const others = [
    'core-backup-2026-11-20T02-03-42.sql', 'auto-backup-before-import.sql',
    `${path.basename(backupSetPaths(directory, day(1)).complete)}.gz`,
  ];
  for (const name of others) await writeFile(path.join(directory, name), 'mine');
  for (const date of [3, 1, 4, 2]) await writeFile(backupSetPaths(directory, day(date)).complete, 'dump');

  await pruneBackupSets(directory, 2);

  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([day(4), day(3)]);
  expect(await readdir(directory)).toEqual(expect.arrayContaining(others));
});

test('a dump that was cut off is not a complete set', async () => {
  await writeFile(backupSetPaths(directory, day(1)).complete, 'dump');
  await writeFile(backupSetPaths(directory, day(2)).partial, 'half a dump');

  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([day(1)]);
});
