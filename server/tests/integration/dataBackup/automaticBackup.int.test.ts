import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { digest } from 'src/api/gallery/imageStore.js';
import { dbConfig } from 'src/config/server-config.js';
import { backUpIfDue, backUpOnStart } from 'src/services/dataBackup/automaticBackup.js';
import { backupSetPaths, backupStatus, listBackupSets } from 'src/services/dataBackup/backupSets.js';
import { fileRows, session, useTempLibrary, writeAudio } from '../../support/audioLibrary.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { resetData } from '../../support/testDb.js';

useTempLibrary();

const HOUR = 60 * 60 * 1000;
let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), 'ttrpg-backups-'));
  vi.stubEnv('TTRPG_GALLERY_DIR', path.join(directory, 'media'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(directory, { recursive: true, force: true });
});

async function existingSet(ageHours: number): Promise<string> {
  const { complete } = backupSetPaths(directory, new Date(Date.now() - ageHours * HOUR));
  await fs.writeFile(complete, 'an earlier set\n-- Dump completed\n');
  return complete;
}

const setFiles = async () => (await listBackupSets(directory)).map(set => set.file);

/** Puts a mysqldump first in PATH that writes half a dump and then stops with an error. */
async function breakMysqldump() {
  const bin = path.join(directory, 'bin');
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, 'mysqldump'), '#!/bin/sh\necho "CREATE TABLE half"\necho "Lost connection" >&2\nexit 3\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
}

test('loading a set brings back a campaign, a character sheet and a playlist', async () => {
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { name: 'Ashes of Ünther 🜂', members: [player.user] });
  const { entity } = (await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
    name: 'Lin', size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null,
    abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails };
  const sheetUrl = `/api/dnd5e/entities/${entity.templateId}/pc-sheet`;
  const readSheet = async () =>
    (await asToken(http.get(`${sheetUrl}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcSheet;
  const created = await readSheet();
  await asToken(http.put(`${sheetUrl}/build?campaignId=${campaign.id}`), player.token)
    .send({ expectedRevision: created.revisions.build, build: created.build, entity: { hp: 24 } }).expect(200);
  const sheet = await readSheet();

  const { scan, createPlaylist } = await session();
  await writeAudio('music/one.wav');
  await writeAudio('music/two.wav');
  await scan();
  const readPlaylist = await createPlaylist((await fileRows()).map(row => row.id).reverse());
  const playlist = await readPlaylist();
  expect(playlist).toHaveLength(2);

  const file = await backUpIfDue(directory);
  await resetData();
  await asToken(http.get('/api/campaigns'), gm.token).expect(401);

  // As a restore is documented: the schemas are dropped first, dnd5e before the core it references. Loading over them
  // would also drop every table one by one, which took as long again as the load.
  execFileSync('mysql', ['--protocol=tcp', `--host=${dbConfig.host}`, `--port=${dbConfig.port}`, `--user=${dbConfig.user}`], {
    env: { ...process.env, MYSQL_PWD: dbConfig.password },
    input: Buffer.concat([Buffer.from('DROP DATABASE audio; DROP DATABASE dnd5e; DROP DATABASE core;\n'), await fs.readFile(file!)]),
  });

  const campaigns = JSON.stringify((await asToken(http.get('/api/campaigns'), gm.token).expect(200)).body);
  expect(campaigns).toContain('Ashes of Ünther 🜂');
  expect(await readSheet()).toEqual(sheet);
  expect(await readPlaylist()).toEqual(playlist);
});

test('a missing cover keeps one SQL dump across restarts until a full backup can follow the repair', async () => {
  const previous = await existingSet(30);
  const gm = await createGm();
  const http = createHttpAgent();
  const playlists = '/api/audio/collections/playlist';
  const created = await asToken(http.post(playlists), gm.token).send({ name: 'Docks' }).expect(201);
  const url = `${playlists}/${created.body.id}`;
  const original = Buffer.from('restored cover');
  const hash = digest(original);
  const imageUrl = `/audio/covers/${hash}.webp`;
  await asToken(http.put(url), gm.token).send({ imageUrl }).expect(200);
  await expect(backUpIfDue(directory)).rejects.toThrow(/Gallery backup incomplete/);
  expect(await setFiles()).toEqual([previous]);
  const [saved] = await listBackupSets(path.join(directory, 'sql-only'));
  expect(await fs.readFile(saved.file, 'utf8')).toContain(imageUrl);
  expect(await backupStatus(directory)).toContain(saved.file);
  // Another check in the same second could overwrite the same name. It must not even run mysqldump.
  const searchPath = process.env.PATH;
  vi.stubEnv('PATH', directory);
  await expect(backUpIfDue(directory)).rejects.toThrow(/pictures still incomplete/);
  expect(await listBackupSets(path.join(directory, 'sql-only'))).toEqual([saved]);
  expect(await setFiles()).toEqual([previous]);

  vi.stubEnv('PATH', searchPath);
  const cover = path.join(directory, 'media', `cover-${hash}`);
  await fs.mkdir(cover, { recursive: true });
  await fs.writeFile(path.join(cover, 'original'), original);
  const complete = await backUpIfDue(directory);
  expect(await setFiles()).toEqual([complete, previous]);
  expect(await fs.readFile(path.join(directory, 'gallery-originals', `cover-${hash}`, 'original'))).toEqual(original);
  expect(await listBackupSets(path.join(directory, 'sql-only'))).toEqual([saved]);
  expect(await backupStatus(directory)).not.toContain(saved.file);
});

describe('when a backup is due', () => {
  test('a set under a day old is kept as it is; an older one gets a newer set beside it', async () => {
    const recent = await existingSet(23);
    expect(await backUpIfDue(directory)).toBeUndefined();
    expect(await setFiles()).toEqual([recent]);

    await fs.rm(recent);
    const old = await existingSet(25);
    const saved = await backUpIfDue(directory);
    expect(await setFiles()).toEqual([saved, old]);
  });

  test('future sets cannot suppress a due database dump, including when pictures are missing', async () => {
    const future = await existingSet(-48);
    const fallback = path.join(directory, 'sql-only');
    await fs.mkdir(fallback);
    await fs.copyFile(future, path.join(fallback, path.basename(future)));
    await fs.mkdir(path.join(directory, 'media', `cover-${'a'.repeat(64)}`), { recursive: true });
    await expect(backUpIfDue(directory)).rejects.toThrow(/Gallery backup incomplete/);
    expect(await listBackupSets(fallback)).toHaveLength(1);
    expect(await fs.readdir(fallback)).toHaveLength(2);
    expect(await fs.readFile(future, 'utf8')).toContain('earlier set');
  });

  test('an empty newer file neither postpones the backup nor costs a retained set', async () => {
    // Keep the oldest two sets within the same month so neither is a monthly checkpoint.
    const start = Date.parse('2026-12-20T00:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const retained = [];
    for (let days = 1; days <= 13; days++) retained.push(await existingSet(days * 24));
    const oldest = await existingSet(14 * 24);
    const empty = await existingSet(1);
    await fs.truncate(empty);

    expect(await backUpIfDue(directory)).toBeUndefined(); // Exactly 24 hours is still fresh.
    vi.setSystemTime(start + 1);
    const saved = await backUpIfDue(directory);

    expect(saved).toBeDefined();
    expect(await setFiles()).toEqual([saved, ...retained]);
    expect((await fs.stat(empty)).size).toBe(0);
    await expect(fs.stat(oldest)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test.each([
    { kind: 'complete', expected: expect.stringMatching(/auto-backup-.*\.sql$/) },
    { kind: 'sql-only', expected: expect.objectContaining({ message: expect.stringMatching(/Gallery backup incomplete/) }) },
  ])('a run of small $kind dumps cannot prune the pre-reset database', async ({ kind, expected }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T00:00:00Z') });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = kind === 'complete' ? directory : path.join(directory, 'sql-only');
    if (kind === 'sql-only') {
      await fs.mkdir(target);
      await fs.mkdir(path.join(directory, 'media', `cover-${'a'.repeat(64)}`), { recursive: true });
    }
    const good = backupSetPaths(target, new Date('2026-12-05T00:00:00Z')).complete;
    const contents = 'campaign data'.repeat(100) + '\n-- Dump completed\n';
    await fs.writeFile(good, contents);
    for (let days = 2; days <= 14; days++) {
      const file = backupSetPaths(target, new Date(Date.now() - days * 24 * HOUR)).complete;
      await fs.writeFile(file, 'small\n-- Dump completed\n');
    }
    await fs.writeFile(path.join(directory, 'mysqldump'), '#!/bin/sh\necho small\necho "-- Dump completed"\n', { mode: 0o755 });
    vi.stubEnv('PATH', directory);
    const result = await backUpIfDue(directory).catch((error: unknown) => error);
    expect(result).toEqual(expected);

    expect(await fs.readFile(good, 'utf8')).toBe(contents);
    expect(await listBackupSets(target)).toHaveLength(15);
    expect(await backupStatus(directory)).toContain('under half');
  });

  test('two servers starting together save one set', async () => {
    await Promise.all([backUpIfDue(directory), backUpIfDue(directory)]);
    expect(await setFiles()).toHaveLength(1);
  });

  test('a server on the test database saves and deletes nothing', async () => {
    for (let days = 2; days < 20; days++) await existingSet(days * 24);
    const before = await fs.readdir(directory);
    await backUpOnStart(directory);
    expect(await fs.readdir(directory)).toEqual(before);
  });
});

describe('a dump that does not finish', () => {
  test('is removed, is reported with its reason, and leaves the last good set', async () => {
    const good = await existingSet(30);
    await breakMysqldump();
    await expect(backUpIfDue(directory)).rejects.toThrow(/exit code 3: Lost connection/);
    expect((await fs.readdir(directory)).sort()).toEqual([path.basename(good), 'bin']);
  });

  test('an empty dump is not published even if mysqldump exits successfully', async () => {
    const good = await existingSet(30);
    await fs.writeFile(path.join(directory, 'mysqldump'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    vi.stubEnv('PATH', directory);
    await expect(backUpIfDue(directory)).rejects.toThrow(/empty file/);
    expect((await fs.readdir(directory)).sort()).toEqual([path.basename(good), 'mysqldump']);
  });

  test.each([false, true])('a successful exit without a closing line publishes nothing (missing picture: %s)', async missing => {
    const good = await existingSet(30);
    if (missing) await fs.mkdir(path.join(directory, 'media', `cover-${'a'.repeat(64)}`), { recursive: true });
    await fs.writeFile(path.join(directory, 'mysqldump'), '#!/bin/sh\necho "CREATE TABLE half"\n', { mode: 0o755 });
    vi.stubEnv('PATH', directory);
    await expect(backUpIfDue(directory)).rejects.toThrow(/Dump completed/);
    expect(await setFiles()).toEqual([good]);
    const entries = await fs.readdir(directory, { recursive: true });
    expect(entries.filter(file => file.endsWith('.sql') || file.endsWith('.partial'))).toEqual([path.basename(good)]);
  });

  test('for lack of a mysqldump program is reported, and the next attempt can still run', async () => {
    const searchPath = process.env.PATH;
    vi.stubEnv('PATH', directory);
    await expect(backUpIfDue(directory)).rejects.toThrow(/mysqldump was not found/);
    vi.stubEnv('PATH', searchPath);
    expect(await backUpIfDue(directory)).toBeDefined();
  });

  test('from a stopped server is cleared by the next backup, which still runs', async () => {
    await fs.writeFile(backupSetPaths(directory, new Date(Date.now() - 1000)).partial, 'half a dump');
    const saved = await backUpIfDue(directory);
    expect(await fs.readdir(directory)).toEqual([path.basename(saved!)]);
  });
});
