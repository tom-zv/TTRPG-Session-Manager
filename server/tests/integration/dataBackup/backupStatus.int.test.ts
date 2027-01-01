import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { serverConfig } from 'src/config/server-config.js';
import { backUpOnStart } from 'src/services/dataBackup/automaticBackup.js';
import * as backupModel from 'src/services/dataBackup/backupModel.js';
import { backupSetPaths } from 'src/services/dataBackup/backupSets.js';
import { createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

test('only a GM sees the complete set age and the latest failed attempt, cleared on recovery', async () => {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), 'ttrpg-backup-status-'));
  const originalReport = serverConfig.backupCopyStatusFile;
  serverConfig.backupCopyStatusFile = path.join(tmp, 'missing.json');
  const original = serverConfig.automaticBackupDir;
  const directory = path.join(tmp, 'auto');
  serverConfig.automaticBackupDir = directory;
  try {
    const http = createHttpAgent();
    const gm = await createGm();
    const player = await createPlayer();
    const read = () => http.get('/api/backups/status');
    await read().expect(401);
    await asToken(read(), player.token).expect(403);
    const status = async () => (await asToken(read(), gm.token).expect(200)).body;
    expect(await status()).toMatchObject({ completeAgeMs: null, lastFailure: null });

    // Simulate a host missing the client program, with only the disposable database and directory.
    vi.spyOn(backupModel, 'isTestDatabase').mockResolvedValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('TTRPG_GALLERY_DIR', path.join(tmp, 'media'));
    const searchPath = process.env.PATH;
    vi.stubEnv('PATH', tmp);
    const before = new Date().toISOString();
    await backUpOnStart();
    const failure = await status();
    expect(failure.completeAgeMs).toBeNull();
    expect(failure.lastFailure.message).toMatch(/mysqldump was not found/);
    expect(failure.lastFailure.failedAt >= before).toBe(true);

    const age = 72 * 60 * 60 * 1000;
    await fs.writeFile(backupSetPaths(directory, new Date(Date.now() - age)).complete, 'old set\n-- Dump completed\n');
    const future = backupSetPaths(directory, new Date(Date.now() + age)).complete;
    await fs.writeFile(future, 'clock ahead\n-- Dump completed\n');
    const old = await status();
    expect(old.completeAgeMs).toBeGreaterThanOrEqual(age);
    expect(old.completeAgeMs).toBeLessThan(age + 60_000);
    expect(old.lastFailure).toEqual(failure.lastFailure);
    expect(old.copyWarning).toMatch(/Could not check/);
    expect(old.inspectionWarning).toMatch(/future/);
    await fs.rm(future);

    const unreadable = backupSetPaths(directory, new Date(Date.now() - 2 * age)).complete;
    await fs.writeFile(unreadable, 'unreadable\n-- Dump completed\n');
    const open = fs.open;
    vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await open(file, flags, mode);
      if (file === unreadable) vi.spyOn(handle, 'read').mockRejectedValue(Object.assign(new Error('disk error'), { code: 'EIO' }));
      return handle;
    });

    vi.stubEnv('PATH', searchPath);
    await backUpOnStart();
    const fresh = await status();
    expect(fresh.completeAgeMs).toBeLessThan(60_000);
    expect(fresh.lastFailure).toBeNull();
    expect(fresh.sizeWarning).toBeNull();
    expect(fresh.inspectionWarning).toContain(path.basename(unreadable));

    const small = backupSetPaths(directory, new Date(Date.now() + 1000)).complete;
    await fs.writeFile(small, 'schema only\n-- Dump completed\n');
    expect((await status()).sizeWarning).toMatch(/under half.*backup just before the drop is protected/);
  } finally {
    serverConfig.backupCopyStatusFile = originalReport;
    serverConfig.automaticBackupDir = original;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
