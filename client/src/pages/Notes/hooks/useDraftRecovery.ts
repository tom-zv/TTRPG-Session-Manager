import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  draftRecoveryStore,
  type DraftRecoveryError,
  type DraftRecoveryRecord,
  type DraftRecoveryScope,
  type DraftRecoveryStore,
} from "../services/draftRecovery.js";
import { isEditDirty, type DraftCheckpoint, type NoteTabSession } from "../services/noteTabSession.js";

/** How long a change waits before it is checkpointed; changes in the meantime join it. */
export const CHECKPOINT_DELAY_MS = 300;

const STORAGE_KEY_PREFIX = "ttrpg:notes:draft:";

export interface RecoveryProblem {
  kind: DraftRecoveryError["kind"];
  action: "checkpoint" | "list" | "remove";
}

export interface DraftRecoverySnapshot {
  /** False without a signed-in GM and a known, readable vault: records then stay untouched and hidden. */
  available: boolean;
  /** Stored drafts that no open tab is editing, newest first. */
  records: DraftRecoveryRecord[];
  /** Stored entries that could not be read, by draft id where the key could be decoded. */
  malformedDraftIds: string[];
  malformedCount: number;
  problem: RecoveryProblem | null;
}

/**
 * How closing or replacing tabs with unsaved changes affects them: their drafts stay in the recovery
 * store, a checkpoint failed, or recovery is not available here at all.
 */
export type LeaveProtection = "recoverable" | "unprotected" | "unavailable";

/** What an editor needs from recovery. */
export interface DraftRecoveryEditorControl {
  available: boolean;
  /**
   * Call when a save starts. Once it succeeds, call the result with the revision that was sent: the
   * record goes away only if it still holds that revision, so edits made while saving stay stored.
   */
  beginSave: (draftId: string) => (savedRevision: number) => void;
  /** An explicit discard: the draft's record goes away whatever its revision. */
  discard: (draftId: string) => void;
}

export const DraftRecoveryContext = createContext<DraftRecoveryEditorControl | null>(null);
export const useDraftRecoveryContext = () => useContext(DraftRecoveryContext);

export function recoveryProblemText(kind: DraftRecoveryError["kind"]): string {
  switch (kind) {
    case "quota": return "browser storage is full";
    case "unavailable": return "browser storage is not available";
    case "stale": return "another window kept a newer copy of this draft";
    case "malformed": return "the stored copy is damaged";
    default: return "the browser refused to store it";
  }
}

const UNAVAILABLE: DraftRecoverySnapshot = {
  available: false,
  records: [],
  malformedDraftIds: [],
  malformedCount: 0,
  problem: null,
};

const scopeKeyOf = (scope: DraftRecoveryScope) => JSON.stringify([scope.accountId, scope.vaultId]);

/**
 * Keeps a local copy of every dirty edit session, for one account and vault at a time. Writes are
 * synchronous; only the moment they run is deferred, and nothing deferred outlives a scope change.
 */
export function createDraftRecoveryController(store: DraftRecoveryStore = draftRecoveryStore, delayMs = CHECKPOINT_DELAY_MS) {
  let scope: { key: string; value: DraftRecoveryScope } | null = null;
  let sessions: ReadonlyMap<string, NoteTabSession> = new Map();
  let unsubscribeSessions: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let listed: { records: DraftRecoveryRecord[]; malformedDraftIds: string[]; malformedCount: number; problem: RecoveryProblem | null } | null = null;
  let listedOpenIds = "";
  let removeProblem: RecoveryProblem | null = null;
  let snapshot = UNAVAILABLE;
  /** The scope each draft was first stored under; a draft never moves to another account or vault. */
  const owners = new Map<string, string>();
  const listeners = new Set<() => void>();

  const openDraftIds = () => {
    const ids = new Set<string>();
    for (const session of sessions.values()) {
      const edit = session.getSnapshot().edit;
      if (edit) ids.add(edit.draftId);
    }
    return ids;
  };

  function publish() {
    let next: DraftRecoverySnapshot;
    if (!scope || !listed) {
      next = UNAVAILABLE;
    } else {
      const open = openDraftIds();
      let checkpointProblem: RecoveryProblem | null = null;
      for (const session of sessions.values()) {
        const edit = session.getSnapshot().edit;
        const failure = edit?.checkpoint.failure;
        if (edit && failure && isEditDirty(edit) && edit.checkpoint.stored !== edit.revision) {
          checkpointProblem = { kind: failure.kind, action: "checkpoint" };
        }
      }
      next = {
        available: true,
        records: listed.records.filter(record => !open.has(record.draftId)),
        malformedDraftIds: listed.malformedDraftIds,
        malformedCount: listed.malformedCount,
        problem: checkpointProblem ?? removeProblem ?? listed.problem,
      };
    }
    const same = next.available === snapshot.available
      && next.problem?.kind === snapshot.problem?.kind
      && next.problem?.action === snapshot.problem?.action
      && next.malformedCount === snapshot.malformedCount
      && next.malformedDraftIds.join("\n") === snapshot.malformedDraftIds.join("\n")
      && next.records.length === snapshot.records.length
      && next.records.every((record, index) => record === snapshot.records[index]);
    if (same) return;
    snapshot = next;
    listeners.forEach(listener => listener());
  }

  function relist() {
    if (!scope) return;
    listedOpenIds = [...openDraftIds()].sort().join("\n");
    const result = store.list(scope.value);
    listed = result.ok
      ? {
        records: result.value,
        malformedDraftIds: result.malformedDraftIds ?? [],
        malformedCount: result.malformedCount ?? 0,
        problem: null,
      }
      : { records: [], malformedDraftIds: [], malformedCount: 0, problem: { kind: result.error.kind, action: "list" } };
  }

  function updateCheckpoint(draftId: string, change: (checkpoint: DraftCheckpoint) => DraftCheckpoint) {
    for (const session of sessions.values()) {
      session.updateEdit(current => {
        if (current?.draftId !== draftId) return current;
        const checkpoint = change(current.checkpoint);
        return checkpoint === current.checkpoint ? current : { ...current, checkpoint };
      });
    }
  }

  function cancel() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  /** Stores every dirty draft whose latest revision is not stored yet, and drops records of drafts that are clean again. */
  function run(force: boolean) {
    cancel();
    if (!scope || running) return;
    const { key, value } = scope;
    running = true;
    let changedRecords = false;
    try {
      for (const session of sessions.values()) {
        const edit = session.getSnapshot().edit;
        if (!edit) continue;
        const owner = owners.get(edit.draftId);
        if (owner === undefined) owners.set(edit.draftId, key);
        else if (owner !== key) continue;
        const { stored, failure } = edit.checkpoint;
        if (isEditDirty(edit)) {
          if (stored === edit.revision || (!force && failure?.revision === edit.revision)) continue;
          const result = store.checkpoint({
            accountId: value.accountId,
            vaultId: value.vaultId,
            draftId: edit.draftId,
            path: edit.path,
            saved: edit.draft.saved,
            baseHash: edit.draft.baseHash,
            draft: edit.draft.draft,
            revision: edit.revision,
            updatedAt: Date.now(),
          });
          const revision = edit.revision;
          updateCheckpoint(edit.draftId, current => result.ok
            ? { stored: Math.max(revision, current.stored ?? revision), failure: null }
            : { ...current, failure: { revision, kind: result.error.kind } });
        } else if (stored !== null) {
          // Undone back to the saved text, saved, reloaded or discarded: the copy is no longer needed.
          const result = store.removeIfRevision(value, edit.draftId, stored);
          if (result.ok) {
            removeProblem = null;
            changedRecords = true;
            updateCheckpoint(edit.draftId, current => current.stored === stored ? { stored: null, failure: null } : current);
          } else {
            removeProblem = { kind: result.error.kind, action: "remove" };
          }
        } else if (failure) {
          updateCheckpoint(edit.draftId, current => current.failure ? { ...current, failure: null } : current);
        }
      }
      if (changedRecords || [...openDraftIds()].sort().join("\n") !== listedOpenIds) relist();
    } finally {
      running = false;
    }
    publish();
  }

  function schedule() {
    if (!scope || running || timer !== null) return;
    timer = setTimeout(() => run(false), delayMs);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    /** Switches account or vault. Nothing pending for the previous one runs afterwards. */
    setScope(next: DraftRecoveryScope | null) {
      const key = next ? scopeKeyOf(next) : null;
      if (key === (scope?.key ?? null)) return;
      cancel();
      // Drafts open now were written for the previous account and vault, even if not stored yet.
      if (scope) {
        for (const draftId of openDraftIds()) if (!owners.has(draftId)) owners.set(draftId, scope.key);
      }
      scope = next && key ? { key, value: next } : null;
      listed = null;
      removeProblem = null;
      if (scope) relist();
      publish();
      schedule();
    },
    setSessions(next: ReadonlyMap<string, NoteTabSession>) {
      unsubscribeSessions.forEach(unsubscribe => unsubscribe());
      sessions = next;
      // An edit that starts or ends changes which drafts are offered, so that shows at once.
      const onChange = () => {
        if (running) return;
        publish();
        schedule();
      };
      unsubscribeSessions = [...next.values()].map(session => session.subscribe(onChange));
      // A closed tab's draft is now listed; a restored one is no longer.
      if (scope) relist();
      publish();
      schedule();
    },
    /** Writes everything pending now, as when the page is hidden or a tab is about to close. */
    flush: () => run(true),
    dispose() {
      cancel();
      unsubscribeSessions.forEach(unsubscribe => unsubscribe());
      unsubscribeSessions = [];
    },
    /** Another window changed the store. */
    refresh() {
      if (!scope) return;
      relist();
      publish();
    },
    /** Flushes, then reports whether leaving these tabs keeps every unsaved draft in them recoverable. */
    describeLeave(tabIds: readonly string[]): LeaveProtection {
      if (!scope) return "unavailable";
      run(true);
      const key = scope.key;
      for (const tabId of tabIds) {
        const edit = sessions.get(tabId)?.getSnapshot().edit;
        if (!edit || !isEditDirty(edit)) continue;
        if (owners.get(edit.draftId) !== key || edit.checkpoint.stored !== edit.revision) return "unprotected";
      }
      return "recoverable";
    },
    beginSave(draftId: string) {
      const key = scope?.key;
      return (savedRevision: number) => {
        // A save that outlived a sign-out or account switch leaves the old account's records alone.
        if (!scope || scope.key !== key) return;
        const result = store.removeIfRevision(scope.value, draftId, savedRevision);
        if (result.ok && result.value) {
          updateCheckpoint(draftId, current => current.stored === savedRevision ? { stored: null, failure: null } : current);
          relist();
        }
        publish();
      };
    },
    /** Deletes one draft's record, for Discard in the editor or the recovery list. */
    discard(draftId: string): DraftRecoveryError | null {
      if (!scope) return null;
      const result = store.remove(scope.value, draftId);
      if (!result.ok) return result.error;
      updateCheckpoint(draftId, () => ({ stored: null, failure: null }));
      relist();
      publish();
      return null;
    },
  };
}

export type DraftRecoveryController = ReturnType<typeof createDraftRecoveryController>;

interface DraftRecoveryOptions {
  /** Null without a signed-in GM, or while the vault's id is unknown or the tree failed to load. */
  scope: DraftRecoveryScope | null;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
}

/**
 * Local recovery for the Notes workspace: checkpoints dirty tabs shortly after each change and when
 * the page is hidden, and lists stored drafts no tab is editing. Pass a memoized `scope`. The
 * controller is created by the caller once (`useState(createDraftRecoveryController)`), so the
 * workspace can ask it about leaving tabs before this hook runs.
 */
export function useDraftRecovery(controller: DraftRecoveryController, { scope, tabSessions }: DraftRecoveryOptions) {
  // The scope first, so drafts of a previous account are never written under the next one.
  useLayoutEffect(() => controller.setScope(scope), [controller, scope]);
  useLayoutEffect(() => controller.setSessions(tabSessions), [controller, tabSessions]);
  useEffect(() => {
    const flush = () => controller.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") controller.flush();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(STORAGE_KEY_PREFIX)) controller.refresh();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("storage", onStorage);
      // Unmounting (sign-out remounts the app) cancels what is pending instead of writing it.
      controller.dispose();
    };
  }, [controller]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const editorControl = useMemo<DraftRecoveryEditorControl>(() => ({
    available: snapshot.available,
    beginSave: controller.beginSave,
    discard: draftId => void controller.discard(draftId),
  }), [controller, snapshot.available]);
  return { snapshot, editorControl };
}
