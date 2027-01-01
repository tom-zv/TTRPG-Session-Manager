import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  draftRecoveryStore,
  type DraftRecoveryError,
  type DraftRecoveryRecord,
  type DraftRecoveryResult,
  type DraftRecoveryScope,
  type DraftRecoveryStore,
} from "../services/draftRecovery.js";
import {
  isEditDirty,
  newDraftId,
  NO_CHECKPOINT,
  type DraftCheckpoint,
  type NoteEditSession,
  type NoteTabSession,
  type StoredDraft,
} from "../services/noteTabSession.js";

/** How long a change waits before it is checkpointed; changes in the meantime join it. */
const CHECKPOINT_DELAY_MS = 300;

const STORAGE_KEY_PREFIX = "ttrpg:notes:draft:";

interface RecoveryProblem {
  kind: DraftRecoveryError["kind"];
  action: "checkpoint" | "list" | "remove";
}

/**
 * A recovery copy that should have gone but could not be removed. It outlives the editor that
 * asked, so the workspace can report it and retry.
 */
export interface RemovalProblem {
  kind: DraftRecoveryError["kind"];
  action: "remove";
  draftId: string;
  /** The note the copy belongs to, or null for a damaged copy. */
  path: string | null;
  /** Why it was being removed: the note was saved, the GM discarded it, or it was no longer needed. */
  reason: "save" | "discard" | "cleanup";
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
  /** The latest removal that failed, until it is retried successfully. */
  removal: RemovalProblem | null;
}

/**
 * How closing or replacing tabs with unsaved changes affects them: their drafts stay in the recovery
 * store, a checkpoint failed, or recovery is not available here at all.
 */
export type LeaveProtection = "recoverable" | "unprotected" | "unavailable";

/** What an editor needs from recovery. */
export interface DraftRecoveryEditorControl {
  /** Identifies local copies even while saves are blocked. */
  checkpointVaultId: string | null;
  /** The vault the workspace shows now, or null while it is unknown. */
  currentVaultId: string | null;
  /**
   * Call when a save starts. Once it succeeds, call the result with the revision that was sent: the
   * record goes away only if it still holds that revision or an older one this window wrote, so
   * edits made while saving, and another window's copy, stay stored.
   */
  beginSave: (draftId: string) => (savedRevision: number) => void;
  /**
   * An explicit discard of this window's copy of the draft, whatever its revision. A failure is
   * also reported by the workspace.
   */
  discard: (draftId: string) => DraftRecoveryError | null;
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
  removal: null,
};

const scopeKeyOf = (scope: DraftRecoveryScope) => JSON.stringify([scope.accountId, scope.vaultId]);

const storedDraftOf = (edit: NoteEditSession): StoredDraft => ({
  draftId: edit.draftId,
  revision: edit.revision,
  draft: edit.draft.draft,
  saved: edit.draft.saved,
  baseHash: edit.draft.baseHash,
});

/** True when `record` is exactly the copy this window stored. */
const isStoredCopy = (record: DraftRecoveryRecord, copy: StoredDraft | null) =>
  copy !== null
  && record.draftId === copy.draftId
  && record.revision === copy.revision
  && record.draft === copy.draft
  && record.saved === copy.saved
  && record.baseHash === copy.baseHash;

/** True when `record` holds the session's current text, saved text and base. */
const holdsEdit = (record: DraftRecoveryRecord | null, edit: NoteEditSession) =>
  record !== null
  && record.revision === edit.revision
  && record.draft === edit.draft.draft
  && record.saved === edit.draft.saved
  && record.baseHash === edit.draft.baseHash;

/**
 * Keeps a local copy of every dirty edit session, for one account and vault at a time. Writes are
 * synchronous; only the moment they run is deferred, and nothing deferred outlives a scope change
 * or the workspace that started it.
 *
 * Another window can edit the same draft (both restored it). Before writing, a window checks that
 * the stored record is still the one it last wrote; otherwise it moves its own edit to a new draft
 * id, so both windows' text survives. Removals check the same way, so neither window deletes the
 * other's copy.
 */
export function createDraftRecoveryController(store: DraftRecoveryStore = draftRecoveryStore, delayMs = CHECKPOINT_DELAY_MS) {
  let scope: { key: string; value: DraftRecoveryScope } | null = null;
  /** Changes with every scope transition and teardown; a save started before then removes nothing. */
  let generation = 0;
  let active = true;
  let sessions: ReadonlyMap<string, NoteTabSession> = new Map();
  let unsubscribeSessions: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let listed: { records: DraftRecoveryRecord[]; malformedDraftIds: string[]; malformedCount: number; problem: RecoveryProblem | null } | null = null;
  let listedOpenIds = "";
  let removal: { problem: RemovalProblem; retry: () => DraftRecoveryResult<boolean> } | null = null;
  let snapshot = UNAVAILABLE;
  /** The scope each draft was first stored under; a draft never moves to another account or vault. */
  const owners = new Map<string, string>();
  /** What this window last stored per draft, kept after its tab closes so a late save can still tell. */
  const known = new Map<string, StoredDraft | null>();
  const listeners = new Set<() => void>();

  const edits = () => {
    const found: { session: NoteTabSession; edit: NoteEditSession }[] = [];
    for (const session of sessions.values()) {
      const edit = session.getSnapshot().edit;
      if (edit) found.push({ session, edit });
    }
    return found;
  };

  const openDraftIds = () => new Set(edits().map(({ edit }) => edit.draftId));

  /** What this window last stored for a draft: its open session's copy, otherwise the remembered one. */
  const lastStoredOf = (draftId: string): StoredDraft | null => {
    const open = edits().find(({ edit }) => edit.draftId === draftId);
    return open ? open.edit.checkpoint.lastStored : known.get(draftId) ?? null;
  };

  function publish() {
    let next: DraftRecoverySnapshot;
    if (!scope || !listed) {
      next = UNAVAILABLE;
    } else {
      const open = openDraftIds();
      let checkpointProblem: RecoveryProblem | null = null;
      for (const { edit } of edits()) {
        const failure = edit.checkpoint.failure;
        if (failure && isEditDirty(edit) && edit.checkpoint.stored !== edit.revision) {
          checkpointProblem = { kind: failure.kind, action: "checkpoint" };
        }
      }
      next = {
        available: true,
        records: listed.records.filter(record => !open.has(record.draftId)),
        malformedDraftIds: listed.malformedDraftIds,
        malformedCount: listed.malformedCount,
        problem: checkpointProblem ?? listed.problem,
        removal: removal?.problem ?? null,
      };
    }
    const same = next.available === snapshot.available
      && next.problem?.kind === snapshot.problem?.kind
      && next.problem?.action === snapshot.problem?.action
      && next.removal === snapshot.removal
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

  /** This window no longer has a copy of `draftId` in the store (removed, or another window's now). */
  function forget(draftId: string) {
    known.set(draftId, null);
    updateCheckpoint(draftId, current =>
      current.stored === null && current.lastStored === null && current.failure === null ? current : NO_CHECKPOINT);
  }

  /**
   * Runs a removal and keeps its failure for the workspace, with a retry. A success clears an
   * earlier failure for the same draft.
   */
  function attemptRemoval(
    problem: () => Omit<RemovalProblem, "kind" | "action">,
    remove: () => DraftRecoveryResult<boolean>,
  ): DraftRecoveryError | null {
    const result = remove();
    if (!result.ok) {
      const next = problem();
      // A routine cleanup failing again does not hide why the GM asked for the copy to go.
      const reason = next.reason === "cleanup" && removal?.problem.draftId === next.draftId ? removal.problem.reason : next.reason;
      removal = { problem: { ...next, reason, kind: result.error.kind, action: "remove" }, retry: remove };
      return result.error;
    }
    if (removal?.problem.draftId === problem().draftId) removal = null;
    return null;
  }

  /**
   * Removes this window's own copy of `draftId` when the store still holds exactly it, at revision
   * `maxRevision` or older. Another window's copy under the same id is left alone.
   */
  function removeOwnCopy(
    value: DraftRecoveryScope,
    draftId: string,
    path: string | null,
    reason: RemovalProblem["reason"],
    maxRevision = Infinity,
  ): DraftRecoveryError | null {
    let notOwn = false;
    let recordPath = path;
    const remove = (): DraftRecoveryResult<boolean> => {
      notOwn = false;
      const read = store.read(value, draftId);
      if (!read.ok) {
        // A damaged record is not this window's copy.
        if (read.error.kind !== "malformed") return read;
        notOwn = true;
        return { ok: true, value: false };
      }
      const record = read.value;
      if (record === null || !isStoredCopy(record, lastStoredOf(draftId))) {
        notOwn = true;
        return { ok: true, value: false };
      }
      recordPath ??= record.path;
      if (record.revision > maxRevision) return { ok: true, value: false };
      const removed = store.removeIfRevision(value, draftId, record.revision);
      if (removed.ok) notOwn = true;
      return removed;
    };
    const failure = attemptRemoval(() => ({ draftId, path: recordPath, reason }), remove);
    if (notOwn) forget(draftId);
    return failure;
  }

  /** True when `draftId` belongs to the current scope; a draft nobody stored yet becomes its own. */
  function claim(draftId: string) {
    if (!scope) return false;
    if (!owners.has(draftId)) owners.set(draftId, scope.key);
    return owners.get(draftId) === scope.key;
  }

  function cancel() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  /** The session with a new draft id, starting at revision 1, so it no longer shares a record. */
  function fork(session: NoteTabSession, edit: NoteEditSession, key: string): NoteEditSession {
    const draftId = newDraftId();
    owners.set(draftId, key);
    known.set(edit.draftId, null);
    session.updateEdit(current => current?.draftId === edit.draftId
      ? { ...current, draftId, revision: 1, checkpoint: NO_CHECKPOINT }
      : current);
    return session.getSnapshot().edit ?? edit;
  }

  /**
   * Stores the session's current revision under its draft id, or under a new id when the stored
   * record is no longer the one this window wrote.
   */
  function checkpointEdit(session: NoteTabSession, original: NoteEditSession, value: DraftRecoveryScope, key: string) {
    let edit = original;
    const read = store.read(value, edit.draftId);
    if (!read.ok && read.error.kind !== "malformed") {
      const { revision } = edit;
      const kind = read.error.kind;
      updateCheckpoint(edit.draftId, current => ({ ...current, failure: { revision, kind } }));
      return;
    }
    // Another window wrote here (or the copy is damaged): keep both, under separate ids.
    if (!read.ok || (read.value !== null && !isStoredCopy(read.value, edit.checkpoint.lastStored))) {
      edit = fork(session, edit, key);
    }
    const copy = storedDraftOf(edit);
    const result = store.checkpoint({
      accountId: value.accountId,
      vaultId: value.vaultId,
      draftId: copy.draftId,
      path: edit.path,
      saved: copy.saved,
      baseHash: copy.baseHash,
      draft: copy.draft,
      revision: copy.revision,
      updatedAt: Date.now(),
    });
    if (result.ok) known.set(copy.draftId, copy);
    updateCheckpoint(copy.draftId, current => result.ok
      ? { stored: copy.revision, failure: null, lastStored: copy }
      : { ...current, failure: { revision: copy.revision, kind: result.error.kind } });
  }

  /**
   * Stores every dirty draft whose latest revision is not stored yet, and drops this window's
   * records of drafts that are clean again. A forced run also checks that stored copies are still
   * this window's, and stores text that is still being composed, which otherwise waits for its end.
   */
  function run(force: boolean) {
    cancel();
    if (!scope || running || !active) return;
    const { key, value } = scope;
    running = true;
    let changedRecords = false;
    let waits = false;
    try {
      for (const { session, edit } of edits()) {
        if (!claim(edit.draftId)) continue;
        const { stored, failure, lastStored } = edit.checkpoint;
        if (isEditDirty(edit)) {
          if (!force) {
            if (stored === edit.revision || failure?.revision === edit.revision) continue;
            if (edit.place.surface?.isComposing()) {
              waits = true;
              continue;
            }
          } else if (stored === edit.revision) {
            const read = store.read(value, edit.draftId);
            if (read.ok && holdsEdit(read.value, edit)) continue;
          }
          checkpointEdit(session, edit, value, key);
          changedRecords = true;
        } else if (stored !== null || lastStored !== null) {
          // Undone back to the saved text, saved, reloaded or discarded: the copy is no longer needed.
          removeOwnCopy(value, edit.draftId, edit.path, "cleanup");
          changedRecords = true;
        } else if (failure) {
          updateCheckpoint(edit.draftId, current => current.failure ? { ...current, failure: null } : current);
        }
      }
      if (changedRecords || [...openDraftIds()].sort().join("\n") !== listedOpenIds) relist();
    } finally {
      running = false;
    }
    publish();
    if (waits) schedule();
  }

  function schedule() {
    if (!scope || running || !active || timer !== null) return;
    timer = setTimeout(() => run(false), delayMs);
  }

  /** A clean session that still has a copy stored loses it now, before its tab can close. */
  const hasObsoleteCopy = () => edits().some(({ edit }) =>
    !isEditDirty(edit) && (edit.checkpoint.stored !== null || edit.checkpoint.lastStored !== null)
    && claim(edit.draftId));

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    /**
     * Switches account or vault. Nothing pending for the previous one runs afterwards, except that a
     * vault change on the same account first stores that vault's drafts under it.
     */
    setScope(next: DraftRecoveryScope | null) {
      const key = next ? scopeKeyOf(next) : null;
      if (key === (scope?.key ?? null)) return;
      if (scope && next && scope.value.accountId === next.accountId) run(true);
      cancel();
      generation += 1;
      // Drafts open now were written for the previous account and vault, even if not stored yet.
      if (scope) {
        for (const draftId of openDraftIds()) if (!owners.has(draftId)) owners.set(draftId, scope.key);
      }
      scope = next && key ? { key, value: next } : null;
      listed = null;
      removal = null;
      if (scope) relist();
      publish();
      schedule();
    },
    setSessions(next: ReadonlyMap<string, NoteTabSession>) {
      unsubscribeSessions.forEach(unsubscribe => unsubscribe());
      // A tab that closes takes its session along; what it stored stays known for a late save.
      for (const { edit } of edits()) {
        if (![...next.values()].some(session => session.getSnapshot().edit?.draftId === edit.draftId)) {
          known.set(edit.draftId, edit.checkpoint.lastStored);
        }
      }
      sessions = next;
      // An edit that starts or ends changes which drafts are offered, so that shows at once.
      const onChange = () => {
        if (running || !active) return;
        if (hasObsoleteCopy()) return run(false);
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
    /** The workspace is mounted again. */
    activate() {
      if (active) return;
      active = true;
      schedule();
    },
    /** The workspace is going away: nothing pending runs, and saves already started remove nothing. */
    dispose() {
      cancel();
      active = false;
      generation += 1;
      unsubscribeSessions.forEach(unsubscribe => unsubscribe());
      unsubscribeSessions = [];
    },
    /** Another window changed the store. */
    refresh() {
      if (!scope) return;
      relist();
      publish();
    },
    /**
     * Flushes, then reports whether leaving these tabs keeps every unsaved draft in them
     * recoverable: the store must hold each one's exact current text.
     */
    describeLeave(tabIds: readonly string[]): LeaveProtection {
      if (!scope) return "unavailable";
      run(true);
      const { key, value } = scope;
      for (const tabId of tabIds) {
        const edit = sessions.get(tabId)?.getSnapshot().edit;
        if (!edit || !isEditDirty(edit)) continue;
        if (owners.get(edit.draftId) !== key || edit.checkpoint.stored !== edit.revision) return "unprotected";
        const read = store.read(value, edit.draftId);
        if (!read.ok || !holdsEdit(read.value, edit)) return "unprotected";
      }
      return "recoverable";
    },
    beginSave(draftId: string) {
      const started = { key: scope?.key, generation, owned: claim(draftId) };
      return (savedRevision: number) => {
        // A save that outlived a sign-out, an account or vault switch, or the workspace removes nothing.
        if (!active || !scope || !started.owned || generation !== started.generation || scope.key !== started.key) return;
        removeOwnCopy(scope.value, draftId, null, "save", savedRevision);
        relist();
        publish();
      };
    },
    /** Removes an open draft's own copy, for Discard and Back to note in the editor. */
    discardEdit(draftId: string): DraftRecoveryError | null {
      // A draft of another vault stays with it.
      if (!scope || !claim(draftId)) return null;
      const failure = removeOwnCopy(scope.value, draftId, null, "discard");
      relist();
      publish();
      return failure;
    },
    /** Deletes one listed draft's record, for Discard in the recovery list or a damaged copy. */
    discard(draftId: string): DraftRecoveryError | null {
      if (!scope) return null;
      const { value } = scope;
      const path = listed?.records.find(record => record.draftId === draftId)?.path ?? null;
      const failure = attemptRemoval(() => ({ draftId, path, reason: "discard" }), () => store.remove(value, draftId));
      if (!failure) forget(draftId);
      relist();
      publish();
      return failure;
    },
    /** Tries the failed removal again. */
    retryRemoval() {
      if (!scope || !removal) return;
      const { problem, retry } = removal;
      const failure = attemptRemoval(() => problem, retry);
      if (!failure) forget(problem.draftId);
      relist();
      publish();
    },
  };
}

export type DraftRecoveryController = ReturnType<typeof createDraftRecoveryController>;

interface DraftRecoveryOptions {
  /** Last known vault for this GM. Only local checkpoints may rely on a cached tree. */
  scope: DraftRecoveryScope | null;
  currentVaultId: string | null;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
}

/**
 * Local recovery for the Notes workspace: checkpoints dirty tabs shortly after each change and when
 * the page is hidden, and lists stored drafts no tab is editing. Pass a memoized `scope`. The
 * controller is created by the caller once (`useState(createDraftRecoveryController)`), so the
 * workspace can ask it about leaving tabs before this hook runs.
 */
export function useDraftRecovery(controller: DraftRecoveryController, { scope, currentVaultId, tabSessions }: DraftRecoveryOptions) {
  // The scope first, so drafts of a previous account are never written under the next one.
  useLayoutEffect(() => controller.setScope(scope), [controller, scope]);
  useLayoutEffect(() => controller.setSessions(tabSessions), [controller, tabSessions]);
  useEffect(() => {
    controller.activate();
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
      // Unmounting (sign-out unmounts the page) cancels what is pending instead of writing it, and
      // revokes saves still in flight.
      controller.dispose();
    };
  }, [controller]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const editorControl = useMemo<DraftRecoveryEditorControl>(() => ({
    checkpointVaultId: scope?.vaultId ?? null,
    currentVaultId,
    beginSave: controller.beginSave,
    discard: controller.discardEdit,
  }), [controller, currentVaultId, scope]);
  return { snapshot: currentVaultId ? snapshot : UNAVAILABLE, editorControl };
}
