import type { Dispatch, SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { createNoteDraft, type DraftState } from "../hooks/useNoteDraft.js";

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

export interface NoteTabSession {
  edit: NoteEditSession | null;
  reader: {
    remember: (body: HTMLDivElement) => void;
    restore: (body: HTMLDivElement) => void;
  };
}

export interface NoteTabSessionControl {
  session: NoteTabSession;
  updateEdit: Dispatch<SetStateAction<NoteEditSession | null>>;
}

export function createNoteTabSession(): NoteTabSession {
  let scrollTop = 0;
  return {
    edit: null,
    reader: {
      remember: body => { scrollTop = body.scrollTop; },
      restore: body => { body.scrollTop = scrollTop; },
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
