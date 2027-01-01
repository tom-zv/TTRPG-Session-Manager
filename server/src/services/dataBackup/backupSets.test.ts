import fs, { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { backupSetPaths, backupStatus, listBackupSets, pruneBackupSets, publishBackupSet } from './backupSets.js';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'ttrpg-backups-'));
  vi.useFakeTimers({ toFake: ['Date'], now: day(250) });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

const dump = 'CREATE TABLE something;\n-- Dump completed on 2026-12-01 03:20:11\n';
const day = (date: number) => new Date(Date.UTC(2026, 11, date, 3, 20, 11));

test('pruning keeps the newest sets and leaves every other file alone', async () => {
  const others = [
    'core-backup-2026-11-20T02-03-42.sql', 'auto-backup-before-import.sql',
    `${path.basename(backupSetPaths(directory, day(1)).complete)}.gz`,
  ];
  for (const name of others) await writeFile(path.join(directory, name), 'mine');
  for (const date of [3, 1, 4, 2]) await writeFile(backupSetPaths(directory, day(date)).complete, dump);

  await pruneBackupSets(directory, 2);

  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([day(4), day(3)]);
  expect(await readdir(directory)).toEqual(expect.arrayContaining(others));
});

test('the newest 14 and the last set in each of the six preceding UTC months survive a year boundary', async () => {
  const recent = Array.from({ length: 14 }, (_, index) => day(51 - index)); // January 2027
  const monthly = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2027, -index, 0, 23, 59, 59)));
  for (const date of [...recent, ...monthly, ...monthly.map(end => new Date(end.getTime() - 1000))]) {
    await writeFile(backupSetPaths(directory, date).complete, dump);
  }
  await pruneBackupSets(directory, 14);
  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([...recent, ...monthly.slice(0, 6)]);
});

test('a sustained shrink keeps the pre-drop set while old small dumps expire and later drops still warn', async () => {
  const file = (date: number) => backupSetPaths(directory, day(date)).complete;
  const good = file(1);
  await writeFile(good, dump.repeat(12));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (let date = 2; date <= 22; date++) {
    await writeFile(file(date), dump.repeat(3));
    await pruneBackupSets(directory, 14);
  }
  expect(await fs.readFile(good, 'utf8')).toBe(dump.repeat(12));
  expect(await listBackupSets(directory)).toHaveLength(15);
  expect(await backupStatus(directory)).toMatch(/under half/);

  await writeFile(file(240), dump.repeat(3));
  await pruneBackupSets(directory, 14);
  expect(await backupStatus(directory)).not.toMatch(/under half/);
  expect(await fs.readFile(good, 'utf8')).toBe(dump.repeat(12));
  await writeFile(file(241), dump);
  await pruneBackupSets(directory, 14);
  expect(await backupStatus(directory)).toMatch(/under half the size of the one before/);
  // Exactly half the original size releases the protected set to ordinary retention.
  await writeFile(file(242), dump.repeat(6));
  expect(await pruneBackupSets(directory, 14)).toContain(good);
  expect(await backupStatus(directory)).not.toMatch(/under half/);
});

test('after a long shutdown the size warning runs for six UTC months from the first small backup', async () => {
  const file = (date: string) => backupSetPaths(directory, new Date(date)).complete;
  const good = file('2026-12-25');
  await writeFile(good, dump.repeat(4));
  await writeFile(file('2027-07-10'), dump);
  expect(await backupStatus(directory)).toMatch(/under half/);

  vi.setSystemTime(new Date('2027-12-31'));
  await writeFile(file('2027-12-31'), dump);
  expect(await backupStatus(directory)).toMatch(/under half/);
  vi.setSystemTime(new Date('2028-01-01'));
  await writeFile(file('2028-01-01'), dump);
  await pruneBackupSets(directory, 1);
  expect(await backupStatus(directory)).not.toMatch(/under half/);
  expect(await fs.readFile(good, 'utf8')).toBe(dump.repeat(4));
});

test('a future timestamp cannot displace monthly history or hide the actual age in either directory', async () => {
  vi.setSystemTime(day(51));
  const monthly = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(2027, -i, 0)));
  const latest = day(48);
  for (const date of [latest, ...monthly]) await writeFile(backupSetPaths(directory, date).complete, dump);
  const fallback = path.join(directory, 'sql-only');
  await mkdir(fallback);
  const future = backupSetPaths(directory, day(660)).complete;
  const futureSql = backupSetPaths(fallback, new Date(Date.now() + 3601_000)).complete;
  for (const file of [future, futureSql]) await writeFile(file, dump);
  await pruneBackupSets(directory, 1);
  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([latest, ...monthly]);
  const status = await backupStatus(directory);
  expect(status).toContain('3 days old');
  expect(status).not.toContain('Gallery backup incomplete');
  for (const file of [future, futureSql]) {
    expect(status).toContain(path.basename(file));
    expect(await fs.readFile(file, 'utf8')).toBe(dump);
  }
  const tolerated = backupSetPaths(directory, new Date(Date.now() + 3600_000)).complete;
  await writeFile(tolerated, dump);
  expect((await listBackupSets(directory))[0].file).toBe(tolerated);
});

test('an unreadable old file is reported and left alone without blocking ordinary retention', async () => {
  const files = [1, 2, 3].map(date => backupSetPaths(directory, day(date)).complete);
  for (const file of files) await writeFile(file, dump);
  const open = fs.open;
  vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
    if (file === files[0]) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return open(file, flags, mode);
  });
  const status = await backupStatus(directory, day(4));
  expect(status).toContain(path.basename(files[0]));
  expect(status).toContain(files[2]);
  expect(await pruneBackupSets(directory, 1)).toEqual([files[1]]);
  expect(await fs.readFile(files[0], 'utf8')).toBe(dump);
});

test('fragments in final names cannot consume retention slots or count as a recovery', async () => {
  const good = backupSetPaths(directory, day(1)).complete;
  await writeFile(good, dump.replaceAll('\n', '\r\n'));
  for (const date of [2, 3, 4]) {
    await writeFile(backupSetPaths(directory, day(date)).complete, dump + 'unfinished');
  }
  expect(await pruneBackupSets(directory, 1)).toEqual([]);
  expect((await listBackupSets(directory)).map(set => set.file)).toEqual([good]);
});

test('a dump that was cut off is not a complete set', async () => {
  await writeFile(backupSetPaths(directory, day(1)).complete, dump);
  const { partial, complete } = backupSetPaths(directory, day(2));
  await writeFile(partial, 'half a dump');
  await expect(publishBackupSet(partial, complete)).rejects.toThrow(/Dump completed/);
  await expect(fs.stat(complete)).rejects.toMatchObject({ code: 'ENOENT' });

  expect((await listBackupSets(directory)).map(set => set.takenAt)).toEqual([day(1)]);
});

test('a name collision during publication cannot replace a good set', async () => {
  const { partial, complete } = backupSetPaths(directory, day(1));
  await writeFile(complete, dump.repeat(4));
  await writeFile(partial, dump);
  await expect(publishBackupSet(partial, complete)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(complete, 'utf8')).toBe(dump.repeat(4));
});

test('a filesystem without hard links can publish to a free name but cannot replace an existing set', async () => {
  const { partial, complete } = backupSetPaths(directory, day(1));
  vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no hard links'), { code: 'ENOTSUP' }));
  await writeFile(partial, dump.repeat(4));
  await publishBackupSet(partial, complete);
  await writeFile(partial, dump);
  await expect(publishBackupSet(partial, complete)).rejects.toThrow();
  expect(await fs.readFile(complete, 'utf8')).toBe(dump.repeat(4));
});

test('only nonempty regular files with real UTC timestamps count toward retention', async () => {
  const file = (date: number) => backupSetPaths(directory, day(date)).complete;
  const partial = backupSetPaths(directory, day(5)).partial;
  const rolledDay = path.join(directory, 'auto-backup-2026-02-29T02-03-42.sql');
  const midnight = path.join(directory, 'auto-backup-2026-12-08T24-00-00.sql');
  const invalid = path.join(directory, 'auto-backup-2026-13-09T02-03-42.sql');
  for (const entry of [file(1), file(2), partial, rolledDay, midnight, invalid]) await writeFile(entry, dump);
  await writeFile(file(3), '');
  await mkdir(file(4));
  await symlink(file(2), file(6));

  expect((await listBackupSets(directory)).map(set => set.file)).toEqual([file(2), file(1)]);
  expect(await pruneBackupSets(directory, 1)).toEqual([file(1)]);
  const kept = [file(2), file(3), file(4), partial, file(6), rolledDay, midnight, invalid];
  expect((await readdir(directory)).sort()).toEqual(kept.map(entry => path.basename(entry)).sort());
});

test('status reports unusable names separately from the age of the newest complete set', async () => {
  const empty = backupSetPaths(directory, day(3)).complete;
  const invalid = 'auto-backup-2026-12-32T02-03-42.sql';
  await writeFile(empty, '');
  await writeFile(path.join(directory, invalid), dump);
  expect(await backupStatus(directory, day(4))).toContain('no complete set');

  const good = backupSetPaths(directory, day(2)).complete;
  await writeFile(good, dump);
  const status = await backupStatus(directory, day(4));
  expect(status).toContain(`${path.basename(empty)} (empty file)`);
  expect(status).toContain(`${invalid} (invalid timestamp)`);
  expect(status).toContain(`2 days old (${good})`);
  expect(status).toContain('SQL contents unchecked');
});

test('a set pruned during listing does not hide the remaining set or cause a warning', async () => {
  const good = backupSetPaths(directory, day(1)).complete;
  const gone = backupSetPaths(directory, day(2)).complete;
  await writeFile(good, dump);
  await writeFile(gone, dump);
  const lstat = fs.lstat;
  vi.spyOn(fs, 'lstat').mockImplementation(async (file, options) => {
    if (file === gone) await rm(gone);
    return lstat(file, options);
  });
  const status = await backupStatus(directory, day(3));
  expect(status).toContain(good);
  expect(status).not.toContain(path.basename(gone));
});

test('a metadata error skips only that set and leaves it on disk when other backups expire', async () => {
  const [unreadable, expired, newest] = [1, 2, 3].map(date => backupSetPaths(directory, day(date)).complete);
  for (const file of [unreadable, expired, newest]) await writeFile(file, dump);
  const lstat = fs.lstat;
  vi.spyOn(fs, 'lstat').mockImplementation(async (file, options) => {
    if (file === unreadable) throw Object.assign(new Error('metadata unavailable'), { code: 'EIO' });
    return lstat(file, options);
  });
  const status = await backupStatus(directory);
  expect(status).toContain(path.basename(unreadable));
  expect(status).toContain('metadata unavailable');
  expect(status).toContain(newest);
  expect(await pruneBackupSets(directory, 1)).toEqual([expired]);
  expect(await fs.readFile(unreadable, 'utf8')).toBe(dump);
});
