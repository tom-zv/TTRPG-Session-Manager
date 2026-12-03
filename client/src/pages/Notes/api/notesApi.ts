import type { CreateNoteRequestDTO, NoteDTO, NoteSearchResponseDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

const BASE = "/api/notes";

export class NotesApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "NotesApiError";
  }
}

/** Sends the JSON headers unless `init` brings its own. */
async function requestJson<T>(url: string, failure: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    headers: authenticatedJsonHeaders(),
    credentials: "include",
    ...init,
  });
  if (!response.ok) {
    const error = await writeFailure(response, failure);
    throw new NotesApiError(error.message, response.status);
  }
  return response.json() as Promise<T>;
}

export const NotesApi = {
  getTree(signal?: AbortSignal): Promise<NoteTreeDTO> {
    return requestJson(BASE + "/tree", "Failed to load the notes tree", { signal });
  },
  getNote(path: string, signal?: AbortSignal): Promise<NoteDTO> {
    return requestJson(BASE + "/note?path=" + encodeURIComponent(path), "Failed to load the note", { signal });
  },
  /** Replaces the note if it still has the content `baseHash` was read from; otherwise 412. */
  saveNote(path: string, content: string, baseHash: string): Promise<NoteDTO> {
    return requestJson(BASE + "/note?path=" + encodeURIComponent(path), "Failed to save the note", {
      method: "PUT",
      headers: {
        ...authenticatedJsonHeaders(),
        "Content-Type": "text/markdown; charset=utf-8",
        "If-Match": '"' + baseHash + '"',
      },
      body: content,
    });
  },
  /** Creates an empty note; 409 when anything already has that name, 404 when its folder does not exist. */
  createNote(path: string): Promise<NoteDTO> {
    const body: CreateNoteRequestDTO = { path };
    return requestJson(BASE + "/note", "Failed to create the note", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  /** Saved notes whose title or text contains `query` (trimmed, 2–200 characters). */
  searchNotes(query: string, signal?: AbortSignal): Promise<NoteSearchResponseDTO> {
    return requestJson(BASE + "/search?q=" + encodeURIComponent(query), "Failed to search the notes", { signal });
  },
};
