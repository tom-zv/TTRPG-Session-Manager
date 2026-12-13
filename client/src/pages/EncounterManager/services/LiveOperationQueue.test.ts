import fc from "fast-check";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LiveOperationQueue } from "./LiveOperationQueue.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function client() {
  let version = 0;
  const applied: number[] = [];
  const resync = vi.fn(async () => {});
  const queue = new LiveOperationQueue<number>({
    getVersion: () => version,
    isReady: () => true,
    apply: operation => {
      applied.push(...operation.appliedEvents);
      version = operation.version;
    },
    resync,
    onError: error => { throw error; },
  });

  return {
    applied, resync,
    version: () => version,
    receive: (v: number) => queue.receive({
      encounterId: 12, operationId: String(v), version: v, createdAt: "", appliedEvents: [v],
    }),
    snapshot: (at: number) => {
      const covered = queue.takeThrough(at);
      version = at;
      return covered.flatMap(operation => operation.appliedEvents);
    },
    dispose: () => queue.dispose(),
  };
}

test("each delivery applies exactly the uninterrupted prefix, regardless of order or duplicates", () => {
  const ordered = [1, 2, 3, 4, 5, 6, 7, 8];
  const deliveries = fc.array(fc.integer({ min: 1, max: ordered.length }), { minLength: 1, maxLength: 8 })
    .chain(duplicates => fc.shuffledSubarray([...ordered, ...duplicates], {
      minLength: ordered.length + duplicates.length,
    }));

  fc.assert(fc.property(deliveries, sequence => {
    const board = client();
    const received = new Set<number>();
    for (const v of sequence) {
      board.receive(v);
      received.add(v);
      const missing = ordered.find(value => !received.has(value));
      const expected = missing === undefined ? ordered : ordered.slice(0, missing - 1);
      expect(board.applied).toEqual(expected);
      expect(board.version()).toBe(expected.length);
    }
    board.dispose();
  }));
});

test("closing a gap before the deadline avoids a rejoin", () => {
  const board = client();
  board.receive(3);
  vi.advanceTimersByTime(249);
  [1, 2, 2, 4].forEach(board.receive);
  vi.advanceTimersByTime(500);

  expect(board.applied).toEqual([1, 2, 3, 4]);
  expect(board.version()).toBe(4);
  expect(board.resync).not.toHaveBeenCalled();
});

test("one pending rejoin covers earlier events and applies only the suffix received during catch-up", async () => {
  const board = client();
  const joined = Promise.withResolvers<void>();
  board.resync.mockImplementation(() => joined.promise);
  [4, 2, 4].forEach(board.receive);
  await vi.advanceTimersByTimeAsync(250);
  expect(board.resync).toHaveBeenCalledTimes(1);

  [6, 5].forEach(board.receive);
  await vi.advanceTimersByTimeAsync(500);
  expect(board.applied).toEqual([]);
  expect(board.snapshot(4)).toEqual([2, 4]);
  joined.resolve();
  await vi.advanceTimersByTimeAsync(500);

  expect(board.applied).toEqual([5, 6]);
  expect(board.version()).toBe(6);
  expect(board.resync).toHaveBeenCalledTimes(1);
});

test("leaving with a gap cancels the rejoin and ignores late deliveries", () => {
  const board = client();
  board.receive(2);
  board.dispose();
  vi.advanceTimersByTime(500);
  board.receive(1);

  expect(board.resync).not.toHaveBeenCalled();
  expect(board.applied).toEqual([]);
  expect(board.version()).toBe(0);
});
