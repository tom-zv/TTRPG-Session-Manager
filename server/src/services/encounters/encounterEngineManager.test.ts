import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import snapshotModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import { corePool } from "src/db.js";
import { encounterRequest, encounterState, encounterUser } from "../../../tests/fixtures/encounters.js";
import connections from "./encounterConnectionManager.js";
import type { IEncounterEngine } from "./encounterEngine.js";
import { EncounterEngineManager } from "./encounterEngineManager.js";
import encounterRequestQueue from "./encounterRequestQueue.js";
import { EncounterNotFoundError } from "./encounterSystems.js";

const encounterId = 12;
const socketId = "encounter-manager-test-socket";
const inactivityWindow = 5 * 60 * 1000;
const gm = encounterUser();
let manager: EncounterEngineManager;

function modelStorage() {
  const runId = "manager-test-run";
  let latestVersion = 0;
  const connection = {
    query: async () => {},
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("SELECT run_id FROM dnd5e.encounter_action_runs")) return [[{ run_id: runId }]];
      if (sql.startsWith("UPDATE dnd5e.encounter_action_runs SET latest_version")) {
        const [version, id, run, upperBound] = params;
        if (id !== encounterId || run !== runId || typeof version !== "number" ||
            upperBound !== version || version <= latestVersion) return [{ affectedRows: 0 }];
        latestVersion = version;
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("SELECT archived_at")) return [[{ archived_at: null }]];
      if (sql.includes("FROM core.campaign_current_encounters")) return [[{ encounter_id: encounterId }]];
      if (sql.startsWith("SELECT entity_id FROM dnd5e.pc_sheets")) return [[]];
      if (sql.startsWith("SELECT id FROM core.entities")) return [[{ id: 100 }]];
      if (sql.startsWith("SELECT role, hp")) return [[{ role: "creature", hp: 10 }]];
      if (sql.startsWith("SELECT e.id, c.name")) return [[{ id: 100, name: "Template 100", hp: 10, role: "creature" }]];
      return [{}];
    },
  };
  vi.spyOn(corePool, "getConnection").mockResolvedValue(connection as unknown as Awaited<ReturnType<typeof corePool.getConnection>>);
  let stored = encounterState(undefined, { id: encounterId });
  const metadata = vi.spyOn(encounterModel, "getEncounterDetailsById").mockResolvedValue({
    id: encounterId,
    system: "dnd5e",
    campaign_id: 1,
    name: "Test encounter",
    description: "",
    status: "active",
    location: "",
    difficulty: "",
    gm_notes: [],
    created_at: "",
  });
  const load = vi.spyOn(snapshotModel, "getSnapshot").mockImplementation(async () => structuredClone(stored));
  const writes: { id: number; snapshot: DnD5eEncounterState }[] = [];
  const persist = async (id: number, state: DnD5eEncounterState) => {
    stored = structuredClone(state);
    writes.push({ id, snapshot: stored });
  };
  const save = vi.spyOn(snapshotModel, "saveSnapshot").mockImplementation(persist);
  function holdNextSave(failure?: Error) {
    let started!: () => void;
    const pending = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    save.mockImplementationOnce(async (id, snapshot) => {
      started();
      await hold;
      if (failure) throw failure;
      await persist(id, snapshot);
    });
    return { pending, release };
  }
  const memberships: { id: number; copies: Map<number, number> }[] = [];
  const replace = vi.spyOn(encounterModel, "replaceEncounterEntities").mockImplementation(async (id, copies) => {
    memberships.push({ id, copies: new Map(copies) });
  });
  return { metadata, load, save, replace, writes, memberships, holdNextSave };
}

const setTempHp = (engine: IEncounterEngine, tempHp: number) =>
  engine.dispatch(encounterRequest([{ type: "setTempHp", values: { targetId: 0, tempHp } }], {
    encounterId,
  }), gm);

function leaveAndStartExpiry() {
  expect(connections.removeUserBySocketId(socketId)).toBe(encounterId);
  manager.startInactivityTimeout(encounterId);
}

beforeEach(() => {
  vi.useFakeTimers();
  manager = new EncounterEngineManager();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  connections.removeUserBySocketId(socketId);
  manager.discardEngine(encounterId);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("Concurrent loads share one engine and later loads retain its dispatched state.", async () => {
  const { load } = modelStorage();
  let release!: () => void;
  const holdLoad = new Promise<void>((resolve) => { release = resolve; });
  const initial = encounterState();
  load.mockImplementationOnce(async () => {
    await holdLoad;
    return initial;
  });

  const first = manager.getOrLoadEngine(encounterId);
  const second = manager.getOrLoadEngine(encounterId);
  release();
  const [engine, concurrentEngine] = await Promise.all([first, second]);

  expect(concurrentEngine).toBe(engine);
  expect(load).toHaveBeenCalledExactlyOnceWith(encounterId);
  const operation = await setTempHp(engine, 4);
  const loadedAgain = await manager.getOrLoadEngine(encounterId);
  expect(loadedAgain).toBe(engine);
  expect(loadedAgain.snapshot()).toMatchObject({ version: operation.version, entityStates: [{ tempHp: 4 }, { tempHp: 0 }] });
  expect(load).toHaveBeenCalledTimes(1);
});

test("A rejected initial load rejects its waiters but does not poison a later load attempt.", async () => {
  const { load } = modelStorage();
  const failure = new Error("Snapshot read unavailable");
  load.mockRejectedValueOnce(failure);

  const first = manager.getOrLoadEngine(encounterId);
  const second = manager.getOrLoadEngine(encounterId);
  await Promise.all([expect(first).rejects.toBe(failure), expect(second).rejects.toBe(failure)]);
  expect(manager.getEngine(encounterId)).toBeNull();

  const engine = await manager.getOrLoadEngine(encounterId);
  expect(engine.snapshot()).toEqual(normalizeDnD5eEncounterState(encounterState()));
  expect(manager.getEngine(encounterId)).toBe(engine);
});

test("An inactive engine persists and is evicted only after five minutes, and a later load reconstructs stored state.", async () => {
  const { writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  await setTempHp(engine, 4);
  const current = engine.snapshot();
  leaveAndStartExpiry();

  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(writes).toEqual([{ id: encounterId, snapshot: current }]);
  expect(memberships).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBeNull();
  expect(writes).toEqual([
    { id: encounterId, snapshot: current },
    { id: encounterId, snapshot: current },
  ]);
  expect(memberships).toEqual([{ id: encounterId, copies: new Map([[100, 1], [101, 1]]) }]);

  const reloaded = await manager.getOrLoadEngine(encounterId);
  expect(reloaded).not.toBe(engine);
  expect(reloaded.snapshot()).toEqual(current);
});

test("Reacquiring an engine cancels its inactivity expiry and a later last-leave starts a fresh five-minute window.", async () => {
  const { writes } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  leaveAndStartExpiry();
  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);

  expect(await manager.getOrLoadEngine(encounterId)).toBe(engine);
  // The socket is tracked after reacquiring the engine in the join flow.
  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(writes).toEqual([]);

  connections.addUser(encounterId, socketId);
  leaveAndStartExpiry();
  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(writes).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBeNull();
  expect(writes).toEqual([{ id: encounterId, snapshot: engine.snapshot() }]);
});

test("Inactive-only cleanup retains an engine when a socket is present before cleanup or arrives during its pending save.", async () => {
  const { holdNextSave, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  const current = engine.snapshot();
  connections.addUser(encounterId, socketId);

  await manager.cleanupEngine(encounterId, { onlyIfInactive: true });
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(writes).toEqual([]);
  expect(memberships).toEqual([]);

  connections.removeUserBySocketId(socketId);
  const { pending, release } = holdNextSave();
  const cleanup = manager.cleanupEngine(encounterId, { onlyIfInactive: true });
  try {
    await Promise.race([pending, cleanup]);
    connections.addUser(encounterId, socketId);
    expect(manager.getEngine(encounterId)).toBe(engine);
    expect(writes).toEqual([]);
  } finally {
    release();
    await cleanup;
  }

  expect(writes).toEqual([{ id: encounterId, snapshot: current }]);
  expect(memberships).toEqual([{ id: encounterId, copies: new Map([[100, 1], [101, 1]]) }]);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(engine.snapshot()).toEqual(current);
});

test("A failed cleanup retains the engine and its state for a later successful cleanup.", async () => {
  const { save, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  await setTempHp(engine, 4);
  const current = engine.snapshot();
  const failure = new Error("Cleanup write unavailable");
  save.mockRejectedValueOnce(failure);

  await expect(manager.cleanupEngine(encounterId, { onlyIfInactive: true })).rejects.toBe(failure);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(engine.snapshot()).toEqual(current);
  expect(writes).toEqual([{ id: encounterId, snapshot: current }]);
  expect(memberships).toEqual([]);

  await manager.cleanupEngine(encounterId, { onlyIfInactive: true });
  expect(manager.getEngine(encounterId)).toBeNull();
  expect(writes).toEqual([
    { id: encounterId, snapshot: current },
    { id: encounterId, snapshot: current },
  ]);
  expect(memberships).toEqual([{ id: encounterId, copies: new Map([[100, 1], [101, 1]]) }]);
});

test("After each failed idle save the same board waits another five minutes before retrying both writes.", async () => {
  const { save, replace, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  await setTempHp(engine, 4);
  const current = engine.snapshot();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  save.mockRejectedValueOnce(new Error("Snapshot unavailable"));
  replace.mockRejectedValueOnce(new Error("Membership unavailable"));
  leaveAndStartExpiry();

  for (const attempt of [1, 2]) {
    await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
    expect(save).toHaveBeenCalledTimes(attempt);
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.getEngine(encounterId)).toBe(engine);
    expect(engine.snapshot()).toEqual(current);
    expect(memberships).toEqual([]);
    expect(errors).toHaveBeenCalledTimes(attempt);
    expect(vi.getTimerCount()).toBe(1);
  }

  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
  expect(manager.getEngine(encounterId)).toBe(engine);
  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBeNull();
  // The command, the partial save and the successful retry all wrote the same snapshot.
  expect(writes.map(write => write.snapshot)).toEqual([current, current, current]);
  expect(memberships).toEqual([{ id: encounterId, copies: new Map([[100, 1], [101, 1]]) }]);
  expect(vi.getTimerCount()).toBe(0);
});

test("Rejoining before a retry protects the next command and starts a fresh idle window on leave.", async () => {
  const { save, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  vi.spyOn(console, "error").mockImplementation(() => {});
  save.mockRejectedValueOnce(new Error("Snapshot unavailable"));
  leaveAndStartExpiry();
  await vi.advanceTimersByTimeAsync(inactivityWindow + 1000);

  await encounterRequestQueue.enqueue(encounterId, async () => {
    expect(await manager.getOrLoadEngine(encounterId)).toBe(engine);
    connections.addUser(encounterId, socketId);
  });
  expect(vi.getTimerCount()).toBe(0);
  await encounterRequestQueue.enqueue(encounterId, () => setTempHp(engine, 7));
  const current = engine.snapshot();
  leaveAndStartExpiry();

  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
  expect(writes).toEqual([{ id: encounterId, snapshot: current }]);
  expect(memberships).toEqual([]);
  expect(manager.getEngine(encounterId)).toBe(engine);
  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBeNull();
  expect((await manager.getOrLoadEngine(encounterId)).snapshot()).toEqual(current);
});

test("A stalled retry delays deletion on its board alone and a failed retry cannot revive the deleted board.", async () => {
  const { save, holdNextSave, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  vi.spyOn(console, "error").mockImplementation(() => {});
  save.mockRejectedValueOnce(new Error("Snapshot unavailable"));
  manager.startInactivityTimeout(encounterId);
  await vi.advanceTimersByTimeAsync(inactivityWindow);

  const { pending, release } = holdNextSave(new Error("Still unavailable"));
  vi.advanceTimersByTime(inactivityWindow);
  await pending;
  const deletion = encounterRequestQueue.enqueue(encounterId, async () => manager.discardEngine(encounterId));
  try {
    await encounterRequestQueue.enqueue(encounterId + 1, async () => {
      expect(manager.getEngine(encounterId)).toBe(engine);
    });
  } finally {
    release();
    await deletion;
  }

  await setImmediate();
  expect(manager.getEngine(encounterId)).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(inactivityWindow);
  expect(writes).toEqual([]);
  expect(memberships).toEqual([]);
});

test("A late save failure cannot schedule cleanup for a replacement engine.", async () => {
  const { holdNextSave, writes, memberships } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { pending, release } = holdNextSave(new Error("Snapshot unavailable"));
  manager.startInactivityTimeout(encounterId);
  vi.advanceTimersByTime(inactivityWindow);
  await pending;
  manager.discardEngine(encounterId);
  const replacement = await manager.getOrLoadEngine(encounterId);
  release();
  await setImmediate();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(inactivityWindow);
  expect(replacement).not.toBe(engine);
  expect(manager.getEngine(encounterId)).toBe(replacement);
  expect(writes).toEqual([]);
  expect(memberships).toEqual([]);
});

test("Discarding a deleted encounter cancels expiry and drops its engine without saving it.", async () => {
  const { metadata, writes, memberships } = modelStorage();
  await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  leaveAndStartExpiry();
  const timersBeforeDiscard = vi.getTimerCount();

  metadata.mockResolvedValue(null);
  manager.discardEngine(encounterId);

  expect(manager.getEngine(encounterId)).toBeNull();
  expect(vi.getTimerCount()).toBe(timersBeforeDiscard - 1);
  await expect(manager.getOrLoadEngine(encounterId)).rejects.toBeInstanceOf(EncounterNotFoundError);
  await vi.advanceTimersByTimeAsync(inactivityWindow);
  expect(writes).toEqual([]);
  expect(memberships).toEqual([]);
});

test("Inactivity cleanup cannot overwrite an operation committed after a rejoin.", async () => {
  const { holdNextSave } = modelStorage();
  await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  leaveAndStartExpiry();

  const { pending, release } = holdNextSave();
  const cleanup = manager.cleanupEngine(encounterId, { onlyIfInactive: true });
  await pending;
  const rejoin = encounterRequestQueue.enqueue(encounterId, async () => {
    await manager.getOrLoadEngine(encounterId);
    connections.addUser(encounterId, socketId);
  });
  const command = rejoin.then(() => encounterRequestQueue.enqueue(encounterId, async () =>
    setTempHp(await manager.getOrLoadEngine(encounterId), 4)));

  // Drain all unblocked work. Without serialization the command commits before the stale save resumes.
  await setImmediate();
  release();
  const [, operation] = await Promise.all([cleanup, command]);

  manager.discardEngine(encounterId);
  const reloaded = await manager.getOrLoadEngine(encounterId);
  expect(reloaded.snapshot()).toMatchObject({ version: operation.version, entityStates: [{ tempHp: 4 }, { tempHp: 0 }] });
});

test("Queued deletion cannot leave a cleanup writing snapshot or membership after the encounter is gone.", async () => {
  const { metadata, writes, memberships, holdNextSave } = modelStorage();
  await manager.getOrLoadEngine(encounterId);
  const { pending, release } = holdNextSave();
  const cleanup = manager.cleanupEngine(encounterId, { onlyIfInactive: true });
  await pending;
  const deletion = encounterRequestQueue.enqueue(encounterId, async () => {
    metadata.mockResolvedValue(null);
    manager.discardEngine(encounterId);
    return { writes: [...writes], memberships: [...memberships] };
  });

  await setImmediate();
  release();
  const [, atDeletion] = await Promise.all([cleanup, deletion]);
  expect({ writes, memberships }).toEqual(atDeletion);
  expect(manager.getEngine(encounterId)).toBeNull();
  await expect(manager.getOrLoadEngine(encounterId)).rejects.toBeInstanceOf(EncounterNotFoundError);
});

test("An expiry waiting behind a rejoin respects the next five-minute inactivity window.", async () => {
  const { writes } = modelStorage();
  const engine = await manager.getOrLoadEngine(encounterId);
  connections.addUser(encounterId, socketId);
  leaveAndStartExpiry();

  await encounterRequestQueue.enqueue(encounterId, async () => {
    vi.advanceTimersByTime(inactivityWindow);
    await manager.getOrLoadEngine(encounterId);
    connections.addUser(encounterId, socketId);
    leaveAndStartExpiry();
  });

  await vi.advanceTimersByTimeAsync(inactivityWindow - 1);
  expect(manager.getEngine(encounterId)).toBe(engine);
  expect(writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(manager.getEngine(encounterId)).toBeNull();
});
