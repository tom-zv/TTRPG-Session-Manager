import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_BYTES = 16 * 1024;
const UNCHECKED = 'Could not check whether backups have been copied off this server.';

async function readReport(file: string): Promise<unknown> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    const { size } = stat;
    if (!stat.isFile() || size > MAX_BYTES) return null;
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead !== size) return null;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } finally {
    await handle.close();
  }
}

function copiedTime(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return NaN;
  // Date.parse rolls February 30 into March. Check the local calendar date before applying the offset.
  const date = value.slice(0, 10);
  if (new Date(date).toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

export async function copyWarning(file: string | null, now = Date.now()): Promise<string | null> {
  if (!file) return null;
  try {
    const report = await readReport(file);
    if (!report || typeof report !== 'object' || !('copiedAt' in report) || !('problem' in report)) return UNCHECKED;
    const { copiedAt, problem } = report;
    if (problem !== null && typeof problem !== 'string') return UNCHECKED;

    let warning = 'Backups have never been copied off this server.';
    if (copiedAt !== null) {
      const age = now - copiedTime(copiedAt);
      if (!Number.isFinite(age) || age < -HOUR) return UNCHECKED;
      if (age <= 3 * DAY) return null;
      warning = `Backups have not been copied off this server for ${Math.floor(age / DAY)} days.`;
    }
    const reason = stripVTControlCharacters(problem ?? '').replace(/\p{Cc}/gu, ' ').trim();
    return reason ? `${warning} Last attempt failed: ${reason.slice(0, 300)}` : warning;
  } catch {
    return UNCHECKED;
  }
}
