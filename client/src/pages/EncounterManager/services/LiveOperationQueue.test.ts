import fc from "fast-check";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { LiveOperationQueue } from "./LiveOperationQueue.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function client(rejectVersion?: number) {
  const onError = vi.fn();
  let version = 0;
  const applied: number[] = [];
  const resync = vi.fn(async () => {});
  const queue = new LiveOperationQueue<number>({
    getVersion: () => version,
    isReady: () => true,
    apply: operation => {
      if (operation.version === rejectVersion) throw new Error("Replay mismatch");
      applied.push(...operation.appliedEvents);
      version = operation.version;
    },
    resync,
    onError,
  });

  return {
    applied, resync, onError,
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

test("a failed replay waits for the snapshot and resumes with the buffered suffix", async () => {
  const board = client(2);
  const joined = Promise.withResolvers<void>();
  board.resync.mockImplementation(() => joined.promise);
  [1, 3, 2, 2].forEach(board.receive);
  await vi.advanceTimersByTimeAsync(500);
  expect(board.version()).toBe(1);
  expect(board.applied).toEqual([1]);
  expect(board.snapshot(2)).toEqual([2]);
  joined.resolve();
  await vi.advanceTimersByTimeAsync(500);
  expect(board.applied).toEqual([1, 3]);
  expect(board.resync).toHaveBeenCalledTimes(1);
  expect(board.onError).not.toHaveBeenCalled();
});

test("a refused replay resync reports once and only new traffic can prompt recovery", async () => {
  const board = client(1);
  const refusal = new Error("Join failed");
  board.resync.mockRejectedValueOnce(refusal);
  board.receive(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(board.onError).toHaveBeenCalledWith(refusal);
  expect(board.resync).toHaveBeenCalledTimes(1);
  expect(board.version()).toBe(0);
  board.receive(2);
  // Even a resolved join with no new state must not start a retry loop.
  await vi.advanceTimersByTimeAsync(2000);
  expect(board.version()).toBe(0);
  expect(board.resync).toHaveBeenCalledTimes(2);
  expect(board.snapshot(2)).toEqual([1, 2]);
  board.receive(3);
  expect(board.applied).toEqual([3]);
});

test.each([41, 42])("a join at %i separates a buffered turn from the following settings edit", joinedVersion => {
  let ready = false;
  let version = 41;
  const live: string[] = [];
  const queue = new LiveOperationQueue<DnD5eEncounterEvent>({
    getVersion: () => version,
    isReady: () => ready,
    apply(operation) {
      version = operation.version;
      live.push(...operation.appliedEvents.map(event => event.type));
    },
    resync: async () => { throw new Error("Unexpected gap"); },
    onError: error => { throw error; },
  });
  const turn = { encounterId: 12, operationId: "turn", version: 42, createdAt: "",
    appliedEvents: [{ type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent] };
  queue.receive({ ...turn, operationId: "settings", version: 43, appliedEvents: [
    { type: "updateEncounterSettings", values: { patch: { automation: { expiry: false } } } },
  ] });
  queue.receive(turn);
  expect(live).toEqual([]);

  version = joinedVersion;
  const covered = queue.takeThrough(version);
  ready = true;
  queue.flush();
  queue.receive(turn);
  expect(covered.map(operation => operation.operationId)).toEqual(joinedVersion === 42 ? ["turn"] : []);
  expect(live).toEqual(joinedVersion === 42 ? ["updateEncounterSettings"] : ["nextTurn", "updateEncounterSettings"]);
  expect(version).toBe(43);
  queue.dispose();
});
