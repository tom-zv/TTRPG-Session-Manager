import type { Dispatch, SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { createNoteDraft, isNoteDraftDirty, type DraftState } from "../hooks/useNoteDraft.js";
import type { EditStatus } from "../hooks/useNoteEdits.js";

export interface NoteEditSession {
  id: symbol;
  path: string;
  draft: DraftState;
  busy: "saving" | "reloading" | null;
  saved: boolean;
  changedOnDisk: boolean;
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
    remember: (body: HTMLDivElement) => void;
    restore: (body: HTMLDivElement) => void;
  };
}

export type NoteTabSessionControl = NoteTabSession & { state: NoteTabState };

function isDirty(edit: NoteEditSession | null) {
  return edit !== null && isNoteDraftDirty(edit.draft);
}

export function createNoteTabSessions() {
  let openSessions: ReadonlyMap<string, NoteTabSession> = new Map();
  let dirtyTabIds: ReadonlySet<string> = new Set();
  const dirtyListeners = new Set<() => void>();

  function create(tabId: string): NoteTabSession {
    let state: NoteTabState = { edit: null, failure: null, outlineOpen: true };
    let scrollTop = 0;
    const listeners = new Set<() => void>();

    function update<K extends keyof NoteTabState>(field: K, change: SetStateAction<NoteTabState[K]>) {
      // A save or reload can finish after this tab has closed.
      if (openSessions.get(tabId) !== session) return;
      const value = typeof change === "function" ? change(state[field]) : change;
      if (value === state[field]) return;
      state = { ...state, [field]: value };
      const dirty = isDirty(state.edit);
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
        remember: body => { scrollTop = body.scrollTop; },
        restore: body => { body.scrollTop = scrollTop; },
      },
    };
    return session;
  }

  return {
    create,
    commitSessions(sessions: ReadonlyMap<string, NoteTabSession>) {
      openSessions = sessions;
      const stillDirty = [...dirtyTabIds].filter(id => sessions.has(id));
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

export function startNoteEdit(note: NoteDTO): NoteEditSession {
  return {
    id: Symbol(),
    path: note.path,
    draft: createNoteDraft(note),
    busy: null,
    saved: false,
    changedOnDisk: false,
    error: null,
    copy: null,
    textarea: createTextareaPosition(),
  };
}
