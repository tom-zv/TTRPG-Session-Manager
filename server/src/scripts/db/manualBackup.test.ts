import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Connection } from 'mysql2/promise';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { backup } from './manualBackup.js';
import { parseDbOptions } from './options.js';
import { resetAfterConfirmation } from './reset.js';

const config = { host: '127.0.0.1', port: 1, user: 'test', password: '' };
const base = 'core-backup-2026-03-04T05-06-07';
let root: string;
let directory: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'manual-backup-'));
  directory = path.join(root, 'dumps');
  await mkdir(directory);
  vi.stubEnv('PATH', root);
  vi.setSystemTime(new Date('2026-03-04T05:06:07.890Z'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function stubDump(script: string) {
  await writeFile(path.join(root, 'mysqldump'), `#!/bin/sh
for schema do
  if [ "$schema" = --databases ]; then echo 'unexpected --databases' >&2; exit 2; fi
done
echo "begin $schema"
${script}
echo "end $schema"
`, { mode: 0o700 });
}

function recordingConnection(onQuery: (sql: string) => void = () => {}) {
  return {
    async query(sql: string) {
      onQuery(sql);
      return [[{ present: 1 }]];
    },
  } as unknown as Connection;
}

test.each([
  ['interrupted', 'kill -TERM $$', /SIGTERM/],
  ['unsuccessful', 'echo "Lost connection" >&2; exit 3', /exit code 3: Lost connection/],
  ['missing', undefined, /mysqldump .*PATH.*--no-backup/],
  ['out of space on flush', '', /ENOSPC/],
] as const)('a dump that is %s reports why and leaves only other backups and partials', async (failure, script, reason) => {
  const previous = path.join(directory, `${base}.sql`);
  const other = path.join(directory, `${base}-other.partial`);
  await writeFile(previous, 'saved');
  await writeFile(other, 'running');
  if (script !== undefined) await stubDump(script);
  if (failure === 'out of space on flush') {
    vi.spyOn(fs, 'fsync').mockImplementationOnce((_fd, done) => done(new Error('ENOSPC')));
  }

  await expect(backup(recordingConnection(), config, ['core'], directory)).rejects.toThrow(reason);
  expect(console.log).not.toHaveBeenCalled();
  expect((await readdir(directory)).sort()).toEqual([path.basename(other), path.basename(previous)]);
  expect(await readFile(previous, 'utf8')).toBe('saved');
  expect(await readFile(other, 'utf8')).toBe('running');
});

test('a write error stops a quiet dump promptly and leaves no file', async () => {
  await stubDump('exec /bin/sleep 4');
  vi.spyOn(fs, 'write').mockImplementationOnce((...args) => {
    const done = args.at(-1) as fs.NoParamCallback;
    done(new Error('ENOSPC'));
  });

  const start = performance.now();
  await expect(backup(recordingConnection(), config, ['core'], directory)).rejects.toThrow(/ENOSPC/);
  expect(performance.now() - start).toBeLessThan(2000);
  expect(await readdir(directory)).toEqual([]);
});

test('a manual dump is private and complete when its final name is announced', async () => {
  await stubDump('');
  const file = path.join(directory, `${base}.sql`);
  const announced: string[] = [];
  vi.mocked(console.log).mockImplementation((message: string) => {
    announced.push(message);
    expect(fs.readFileSync(file, 'utf8')).toBe('begin core\nend core\n');
  });

  expect(await backup(recordingConnection(), config, ['core'], directory)).toEqual([file]);
  expect(announced).toEqual([`Backup: ${file}`]);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readdir(directory)).toEqual([path.basename(file)]);
});

test('concurrent backups in one second each keep their dump and leave the original intact', async () => {
  await stubDump('echo $$');
  const original = path.join(directory, `${base}.sql`);
  await writeFile(original, 'saved');
  const save = () => backup(recordingConnection(), config, ['core'], directory);
  const files = (await Promise.all([save(), save()])).flat();

  expect(await readFile(original, 'utf8')).toBe('saved');
  expect(files.sort()).toEqual([2, 3].map(index => path.join(directory, `${base}-${index}.sql`)));
  const contents = await Promise.all(files.map(file => readFile(file, 'utf8')));
  for (const dump of contents) expect(dump).toMatch(/^begin core\n\d+\nend core\n$/);
  expect(contents[0]).not.toBe(contents[1]);
  expect(await readdir(directory)).toHaveLength(3);
});

test('reset keeps the first dump and changes no schema if the second dump fails', async () => {
  await stubDump('if [ "$schema" = dnd5e ]; then exit 3; fi');
  const statements: string[] = [];
  const connection = recordingConnection(sql => statements.push(sql));

  await expect(resetAfterConfirmation(connection, config, parseDbOptions(['reset']), directory))
    .rejects.toThrow(/exit code 3/);
  expect(statements.join('\n')).not.toMatch(/DROP|CREATE/i);
  expect(await readdir(directory)).toEqual([`${base}.sql`]);
  expect(await readFile(path.join(directory, `${base}.sql`), 'utf8')).toBe('begin core\nend core\n');
});

test('reset publishes both backups before the first drop', async () => {
  await stubDump('');
  let atFirstDrop: string[] | undefined;
  const connection = recordingConnection(sql => {
    if (sql.startsWith('DROP') && !atFirstDrop) atFirstDrop = fs.readdirSync(directory).sort();
  });

  await resetAfterConfirmation(connection, config, parseDbOptions(['reset']), directory);
  expect(atFirstDrop).toEqual([`${base}.sql`, 'dnd5e-backup-2026-03-04T05-06-07.sql']);
});
