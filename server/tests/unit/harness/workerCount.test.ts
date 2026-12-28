import { describe, expect, test } from 'vitest';
import { hasRoomForUi, selectedFiles, workerCount } from '../../support/workerCount.js';

const idle = { availableMiB: 32_000, cpus: 16, othersRunning: 0, files: 83 };

describe('how many integration workers a run gets', () => {
  test('less free memory means fewer workers, down to one', () => {
    const counts = [32_000, 6_000, 4_000, 500].map(availableMiB => workerCount({ ...idle, availableMiB }));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts[0]).toBeGreaterThan(counts[1]);
    expect(counts.at(-1)).toBe(1);
  });

  test('a second run takes only what the first left, and later ones still get one', () => {
    const first = workerCount(idle);
    const second = workerCount({ ...idle, othersRunning: first });
    expect(second).toBeLessThan(first);
    expect(second).toBeGreaterThan(1);
    expect(workerCount({ ...idle, othersRunning: 50 })).toBe(1);
  });

  test('sharing leaves headroom and still respects a tighter memory budget', () => {
    const sharing = { ...idle, parallelSuites: true };
    expect(workerCount(sharing)).toBeLessThan(workerCount(idle));
    expect(workerCount({ ...sharing, availableMiB: 4_000 })).toBe(workerCount({ ...idle, availableMiB: 4_000 }));
  });

  test('a focused run starts no server without a file to run on it', () => {
    expect(workerCount({ ...idle, files: 1 })).toBe(1);
  });
});

test('path filters select files as Vitest does, and anything unclear counts every file', () => {
  const files = ['server/tests/integration/notes/notes.int.test.ts', 'server/tests/integration/items/itemApi.int.test.ts'];
  expect(selectedFiles(files, ['server/tests/integration/notes'])).toEqual([files[0]]);
  expect(selectedFiles(files, ['--reporter=dot', 'itemApi'])).toEqual([files[1]]);
  expect(selectedFiles(files, ['-t', 'notes'])).toEqual(files);
  expect(selectedFiles(files, [])).toEqual(files);
});

test('a browser start waits for memory and reserves room for another session still starting', () => {
  expect(hasRoomForUi(3000, 0, 0)).toBe(false);
  expect(hasRoomForUi(5000, 1, 1)).toBe(false);
  expect(hasRoomForUi(5000, 1, 0)).toBe(true);
  expect(hasRoomForUi(8000, 2, 2)).toBe(true);
});
