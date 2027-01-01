import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { copyWarning } from './copyWarning.js';

const now = Date.parse('2026-03-05T00:00:00Z');
let directory: string;
let file: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'backup-copy-'));
  file = path.join(directory, 'status.json');
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function report(copiedAt: unknown, problem: unknown = null) {
  await writeFile(file, JSON.stringify({ copiedAt, problem }));
  return copyWarning(file, now);
}

test('only copies older than three days warn, even after a failed attempt', async () => {
  expect(await report('2026-03-02T02:00:00+02:00', 'Offline')).toBeNull();
  expect(await report('2026-03-01T23:59:59.999Z')).toMatch(/3 days/);
  expect(await report('2026-02-28T00:00:00Z', 'Offline')).toMatch(/5 days.*Offline/);
  expect(await report('2026-03-05T01:00:00Z')).toBeNull();
});

test('a first copy still pending shows a bounded single-line reason', async () => {
  expect(await report(null)).toMatch(/never been copied/);
  const warning = await report(null, 'Disk full\n' + 'x'.repeat(500));
  expect(warning).toMatch(/never been copied.*Disk full x/);
  expect(warning?.length).toBeLessThan(400);
});

test('an unset path is silent while a missing or unreadable report warns', async () => {
  expect(await copyWarning(null)).toBeNull();
  expect(await copyWarning(file)).toMatch(/Could not check/);
  expect(await copyWarning(directory)).toMatch(/Could not check/);
});

test('invalid or oversized JSON cannot pass as a successful copy', async () => {
  for (const content of ['{', 'null', '{}', '{"copiedAt":null}', '{"problem":null}',
    JSON.stringify({ copiedAt: '2026-03-05T00:00:00Z', problem: null }) + ' '.repeat(16384)]) {
    await writeFile(file, content);
    expect(await copyWarning(file, now)).toMatch(/Could not check/);
  }
  expect(await report(null, {})).toMatch(/Could not check/);
  for (const time of [42, 'today', '2026-03-05', '2026-02-30T00:00:00Z', '2026-03-05T01:00:00.001Z']) {
    expect(await report(time)).toMatch(/Could not check/);
  }
});
