import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { listBackupSets } from 'src/services/dataBackup/backupSets.js';
import { isAlive } from '../../support/scriptedAgent.js';

// Every test database carries the marker that keeps a server from backing it up. These cases follow a
// server on a real one, so only that answer is replaced. Each passes its own temporary directory.
vi.mock('src/services/dataBackup/backupModel.js', async importOriginal => ({
  ...await importOriginal<typeof import('src/services/dataBackup/backupModel.js')>(),
  isTestDatabase: async () => false,
}));

const HOUR = 60 * 60 * 1000;
let directory: string;
let sets: string;
let scheduled: () => number;
const servers: (() => Promise<void>)[] = [];

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), 'ttrpg-recheck-'));
  sets = path.join(directory, 'sets');
  vi.stubEnv('TTRPG_GALLERY_DIR', path.join(directory, 'media'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const timer = vi.spyOn(globalThis, 'setTimeout');
  scheduled = () => timer.mock.calls.filter(([, delay]) => delay === HOUR).length;
});

afterEach(async () => {
  for (const stop of servers.splice(0)) await stop();
  vi.useRealTimers();
  await fs.rm(directory, { recursive: true, force: true });
});

/** A server process of its own as far as backups go: fresh module state and fresh pools. */
async function startServer() {
  vi.resetModules();
  const backups = await import('src/services/dataBackup/automaticBackup.js');
  const { endPools } = await import('src/db.js');
  let isStopped = false;
  const stop = async () => {
    if (isStopped) return;
    isStopped = true;
    await backups.stopBackup();
    await endPools();
  };
  servers.push(stop);
  await backups.keepBackupsCurrent(sets);
  return { stopBackup: backups.stopBackup };
}

/** Lets the hourly checks come due, each one ending and setting the next before the clock moves on. */
async function pass(hours: number, running = 1) {
  for (let hour = 0; hour < hours; hour++) {
    const before = scheduled();
    await vi.advanceTimersByTimeAsync(HOUR);
    await vi.waitFor(() => expect(scheduled()).toBe(before + running), 8000);
  }
}

const setFiles = async () => (await listBackupSets(sets)).map(set => set.file);

async function expectHealthy(files: string[]) {
  for (const file of files) {
    const dump = await fs.readFile(file, 'utf8');
    expect(dump).toContain('CREATE DATABASE');
    expect(dump).toContain('-- Dump completed');
  }
}

/** Puts a mysqldump first in PATH that runs the given shell lines. */
async function replaceMysqldump(script: string) {
  const bin = path.join(directory, 'bin');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, 'mysqldump'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
}

test('a server that stays up takes one set for each day that comes due', async () => {
  // A set's name keeps whole seconds, so it comes due at the 24th or the 25th check. The clock is read clear of both.
  await startServer();
  const [first] = await setFiles();
  await pass(23);
  expect(await setFiles()).toEqual([first]);
  await pass(2);
  const [second] = await setFiles();
  expect(await setFiles()).toEqual([second, first]);
  await pass(22);
  expect(await setFiles()).toEqual([second, first]);
  await pass(3);
  const files = await setFiles();
  expect(files).toHaveLength(3);
  await expectHealthy(files);
}, 30_000);

test('a missing cover for 48 hours leaves daily database history and no complete set', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // An imported cover whose original is gone is checked even without a collection referencing it.
  await fs.mkdir(path.join(directory, 'media', `cover-${'a'.repeat(64)}`), { recursive: true });
  vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'));
  await startServer();
  await pass(48);
  expect(await setFiles()).toEqual([]);
  const dumps = await listBackupSets(path.join(sets, 'sql-only'));
  // waitFor advances the clock too, so the 48th check can already be just past two days.
  expect([2, 3]).toContain(dumps.length);
  expect(dumps.at(-1)?.takenAt.toISOString()).toBe('2026-12-10T00:00:00.000Z');
  for (let i = 1; i < dumps.length; i++) {
    expect(dumps[i - 1].takenAt.getTime() - dumps[i].takenAt.getTime()).toBeGreaterThanOrEqual(24 * HOUR);
  }
  await expectHealthy(dumps.map(set => set.file));
}, 30_000);

test('a failed attempt keeps the older set and is made again at the next check', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await startServer();
  const [good] = await setFiles();
  const searchPath = process.env.PATH;
  await replaceMysqldump('echo "CREATE TABLE half"\nexit 3');
  await pass(26);
  expect(await setFiles()).toEqual([good]);
  expect(await fs.readdir(sets)).toEqual([path.basename(good!)]);
  expect(console.error).toHaveBeenCalled();
  vi.stubEnv('PATH', searchPath);
  await pass(1);
  const files = await setFiles();
  expect(files).toHaveLength(2);
  await expectHealthy(files);
}, 30_000);

test('two servers that stay up save one set for a due day', async () => {
  await startServer();
  await startServer();
  await pass(26, 2);
  expect(await setFiles()).toHaveLength(2);
}, 30_000);

test('a stopped server checks no more, and the next one takes the set when it is due', async () => {
  const server = await startServer();
  const [first] = await setFiles();
  await server.stopBackup();
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(scheduled()).toBe(1);

  vi.setSystemTime(Date.now() - 47 * HOUR);
  await startServer();
  expect(await setFiles()).toEqual([first]);
  await pass(24);
  expect(await setFiles()).toHaveLength(2);
}, 30_000);

test('a stop during a later dump ends it and leaves neither a half set nor another check', async () => {
  const server = await startServer();
  const [first] = await setFiles();
  const pidFile = path.join(directory, 'pid');
  await replaceMysqldump(`echo "CREATE TABLE half"\necho $$ > "${pidFile}"\nexec sleep 60`);
  await pass(23);
  await vi.advanceTimersByTimeAsync(2 * HOUR);
  const pid = await vi.waitFor(async () => {
    const found = Number(await fs.readFile(pidFile, 'utf8'));
    expect(found).toBeGreaterThan(0);
    return found;
  }, 8000);
  await server.stopBackup();
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 2000);
  expect(await fs.readdir(sets)).toEqual([path.basename(first!)]);
  const checks = scheduled();
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(scheduled()).toBe(checks);
}, 30_000);
