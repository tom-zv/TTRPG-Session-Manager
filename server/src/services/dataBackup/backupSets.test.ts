import fs, { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { backupSetPaths, backupStatus, listBackupSets, pruneBackupSets } from './backupSets.js';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'ttrpg-backups-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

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

test('only nonempty regular files with real UTC timestamps count toward retention', async () => {
  const file = (date: number) => backupSetPaths(directory, day(date)).complete;
  const partial = backupSetPaths(directory, day(5)).partial;
  const rolledDay = path.join(directory, 'auto-backup-2026-02-29T02-03-42.sql');
  const midnight = path.join(directory, 'auto-backup-2026-12-08T24-00-00.sql');
  const invalid = path.join(directory, 'auto-backup-2026-13-09T02-03-42.sql');
  for (const entry of [file(1), file(2), partial, rolledDay, midnight, invalid]) await writeFile(entry, 'dump');
  await writeFile(file(3), '');
  await mkdir(file(4));
  await symlink(file(2), file(6));

  expect((await listBackupSets(directory)).map(set => set.file)).toEqual([file(2), file(1)]);
  expect(await pruneBackupSets(directory, 1)).toEqual([file(1)]);
  const kept = [file(2), file(3), file(4), partial, file(6), rolledDay, midnight, invalid];
  expect((await readdir(directory)).sort()).toEqual(kept.map(entry => path.basename(entry)).sort());
});

test('status reports unusable names separately from the age of the newest nonempty set', async () => {
  const empty = backupSetPaths(directory, day(3)).complete;
  const invalid = 'auto-backup-2026-12-32T02-03-42.sql';
  await writeFile(empty, '');
  await writeFile(path.join(directory, invalid), 'dump');
  expect(await backupStatus(directory, day(4))).toContain('no nonempty set');

  const good = backupSetPaths(directory, day(2)).complete;
  await writeFile(good, 'dump');
  const status = await backupStatus(directory, day(4));
  expect(status).toContain(`${path.basename(empty)} (empty file)`);
  expect(status).toContain(`${invalid} (invalid timestamp)`);
  expect(status).toContain(`2 days old (${good})`);
  expect(status).toContain('SQL contents unchecked');
});

test('a set pruned during listing does not hide the remaining set or cause a warning', async () => {
  const good = backupSetPaths(directory, day(1)).complete;
  const gone = backupSetPaths(directory, day(2)).complete;
  await writeFile(good, 'dump');
  await writeFile(gone, 'dump');
  const lstat = fs.lstat;
  vi.spyOn(fs, 'lstat').mockImplementation(async (file, options) => {
    if (file === gone) await rm(gone);
    return lstat(file, options);
  });
  const status = await backupStatus(directory, day(3));
  expect(status).toContain(good);
  expect(status).not.toContain(path.basename(gone));
});

test('a failed inspection stops pruning before any backup is deleted', async () => {
  for (const date of [1, 2, 3]) await writeFile(backupSetPaths(directory, day(date)).complete, 'dump');
  const before = await readdir(directory);
  vi.spyOn(fs, 'lstat').mockRejectedValueOnce(Object.assign(new Error('read failed'), { code: 'EIO' }));

  await expect(pruneBackupSets(directory, 1)).rejects.toMatchObject({ code: 'EIO' });
  expect(await readdir(directory)).toEqual(before);
});
