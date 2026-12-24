import type { Dispatch, SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { createNoteDraft, isNoteDraftDirty, restoredNoteDraft, type DraftState } from "../hooks/useNoteDraft.js";
import type { EditStatus } from "../hooks/useNoteEdits.js";
import type { DraftRecoveryError, DraftRecoveryRecord } from "./draftRecovery.js";
import { TOP_POSITION, type NoteArrival, type ReaderPosition } from "./workspaceState.js";

/** The exact copy this window last wrote to, or restored from, the recovery store. */
export interface StoredDraft {
  draftId: string;
  revision: number;
  draft: string;
  saved: string;
  baseHash: string;
}

/** What the browser's recovery store holds for one edit session. */
export interface DraftCheckpoint {
  /** The revision last written to the recovery store, or null when it holds none. */
  stored: number | null;
  /** The latest write that failed, and why. */
  failure: { revision: number; kind: DraftRecoveryError["kind"] } | null;
  /**
   * What this window last stored for the draft. A stored record that differs was written by
   * another window, so this one neither overwrites nor removes it.
   */
  lastStored: StoredDraft | null;
}

export interface NoteEditSession {
  /** This edit, as opposed to an earlier or later one of the same tab. */
  id: symbol;
  path: string;
  /** Names the draft in the recovery store. Kept through saves, moves, remounts and restores. */
  draftId: string;
  /** The vault the draft was loaded from; a save never goes to another one. Null when unknown. */
  vaultId: string | null;
  /** Grows with every change to the draft's text, saved text or base hash, never reused for `draftId`. */
  revision: number;
  draft: DraftState;
  checkpoint: DraftCheckpoint;
  busy: "saving" | "reloading" | null;
  saved: boolean;
  changedOnDisk: boolean;
  /** Found when a recovered draft was opened: the file changed since the draft's base, or is gone. */
  restoreWarning: "changed" | "missing" | null;
  /** True while a recovered draft's note is being checked on disk; it cannot be saved until then. */
  restoreChecking: boolean;
  error: string | null;
  copy: "copied" | "failed" | null;
  textarea: ReturnType<typeof createTextareaPosition>;
}

export interface ActionEditFailure {
  path: string;
  error: NonNullable<EditStatus["error"]>;
  /** The action the GM wrote and that was not saved, as marker text. */
  unsaved?: string;
}

interface NoteTabState {
  edit: NoteEditSession | null;
  failure: ActionEditFailure | null;
  outlineOpen: boolean;
}

export interface NoteTabSession {
  getSnapshot: () => NoteTabState;
  subscribe: (listener: () => void) => () => void;
  updateEdit: Dispatch<SetStateAction<NoteEditSession | null>>;
  updateFailure: Dispatch<SetStateAction<ActionEditFailure | null>>;
  toggleOutline: () => void;
  reader: {
    remember: (body: HTMLDivElement, passage: ReaderPosition["passage"]) => void;
    restore: (body: HTMLDivElement) => void;
    position: () => ReaderPosition;
    /** The last arrival carried out, so a remounted view does not move the reader again. */
    arrived: () => { arrival: NoteArrival; missing: boolean } | null;
    arrive: (arrival: NoteArrival, missing: boolean) => void;
  };
}

export type NoteTabSessionControl = NoteTabSession & { state: NoteTabState };

export function isEditDirty(edit: NoteEditSession | null) {
  return edit !== null && isNoteDraftDirty(edit.draft);
}

export function createNoteTabSessions() {
  let openSessions: ReadonlyMap<string, NoteTabSession> = new Map();
  let dirtyTabIds: ReadonlySet<string> = new Set();
  const dirtyListeners = new Set<() => void>();

  function create(tabId: string): NoteTabSession {
    let state: NoteTabState = { edit: null, failure: null, outlineOpen: true };
    let position = TOP_POSITION;
    let arrived: ReturnType<NoteTabSession["reader"]["arrived"]> = null;
    const listeners = new Set<() => void>();

    function update<K extends keyof NoteTabState>(field: K, change: SetStateAction<NoteTabState[K]>) {
      // A save or reload can finish after this tab has closed.
      if (openSessions.get(tabId) !== session) return;
      const value = typeof change === "function" ? change(state[field]) : change;
      if (value === state[field]) return;
      state = { ...state, [field]: value };
      const dirty = isEditDirty(state.edit);
      if (dirty !== dirtyTabIds.has(tabId)) {
        const next = new Set(dirtyTabIds);
        if (dirty) next.add(tabId);
        else next.delete(tabId);
        dirtyTabIds = next;
        dirtyListeners.forEach(listener => listener());
      }
      listeners.forEach(listener => listener());
    }

    const session: NoteTabSession = {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      updateEdit: change => update("edit", change),
      updateFailure: change => update("failure", change),
      toggleOutline: () => update("outlineOpen", open => !open),
      reader: {
        remember: (body, passage) => { position = { scrollTop: body.scrollTop, passage }; },
        restore: body => { body.scrollTop = position.scrollTop; },
        position: () => position,
        arrived: () => arrived,
        arrive: (arrival, missing) => { arrived = { arrival, missing }; },
      },
    };
    return session;
  }

  return {
    create,
    commitSessions(sessions: ReadonlyMap<string, NoteTabSession>) {
      openSessions = sessions;
      // A tab id can get a new session (another account signed in): only a dirty session counts.
      const stillDirty = [...dirtyTabIds].filter(id => isEditDirty(sessions.get(id)?.getSnapshot().edit ?? null));
      if (stillDirty.length === dirtyTabIds.size) return;
      dirtyTabIds = new Set(stillDirty);
      dirtyListeners.forEach(listener => listener());
    },
    getDirtyTabIds: () => dirtyTabIds,
    subscribeToDirtyTabIds(listener: () => void) {
      dirtyListeners.add(listener);
      return () => { dirtyListeners.delete(listener); };
    },
  };
}

function createTextareaPosition() {
  let scrollTop = 0;
  let scrollLeft = 0;
  let selection: Parameters<HTMLTextAreaElement["setSelectionRange"]> | undefined;
  return {
    rememberScroll(field: HTMLTextAreaElement) {
      scrollTop = field.scrollTop;
      scrollLeft = field.scrollLeft;
    },
    rememberSelection(field: HTMLTextAreaElement) {
      selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
    },
    restore(field: HTMLTextAreaElement) {
      if (selection) field.setSelectionRange(...selection);
      field.scrollTop = scrollTop;
      field.scrollLeft = scrollLeft;
    },
  };
}

/** A random id; `randomUUID` needs a secure context, which a LAN address is not. */
export function newDraftId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export const NO_CHECKPOINT: DraftCheckpoint = { stored: null, failure: null, lastStored: null };

function editSession(
  path: string,
  vaultId: string | null,
  draftId: string,
  revision: number,
  draft: DraftState,
  checkpoint: DraftCheckpoint,
): NoteEditSession {
  return {
    id: Symbol(),
    path,
    draftId,
    vaultId,
    revision,
    draft,
    checkpoint,
    busy: null,
    saved: false,
    changedOnDisk: false,
    restoreWarning: null,
    restoreChecking: false,
    error: null,
    copy: null,
    textarea: createTextareaPosition(),
  };
}

export function startNoteEdit(note: NoteDTO, vaultId: string | null = null): NoteEditSession {
  return editSession(note.path, vaultId, newDraftId(), 0, createNoteDraft(note), NO_CHECKPOINT);
}

/**
 * An edit that continues a recovered draft: same id and revision, so its next change is stored as
 * `record.revision + 1`, and the record's base hash, so a save over a newer file is refused.
 */
export function startRestoredNoteEdit(record: DraftRecoveryRecord): NoteEditSession {
  const { draftId, revision, draft, saved, baseHash } = record;
  return {
    ...editSession(
      record.path,
      record.vaultId,
      draftId,
      revision,
      restoredNoteDraft(record),
      { stored: revision, failure: null, lastStored: { draftId, revision, draft, saved, baseHash } },
    ),
    restoreChecking: true,
  };
}

/**
 * The session as a new draft of `vaultId`, after the note was reloaded from that vault: the old
 * draft id stays with the vault it was stored for.
 */
export function rebindToVault(session: NoteEditSession, vaultId: string): NoteEditSession {
  return { ...session, vaultId, draftId: newDraftId(), revision: 0, checkpoint: NO_CHECKPOINT };
}

/** `session` with `draft`; a change to the text, saved text or base hash is a new revision. */
export function withDraft(session: NoteEditSession, draft: DraftState): NoteEditSession {
  if (draft === session.draft) return session;
  const changed = draft.draft !== session.draft.draft
    || draft.saved !== session.draft.saved
    || draft.baseHash !== session.draft.baseHash;
  return { ...session, draft, revision: changed ? session.revision + 1 : session.revision };
}
