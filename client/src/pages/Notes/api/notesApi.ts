import type {
  CreateNoteBackupRequestDTO,
  CreateNoteRequestDTO,
  NoteBackupDTO,
  NoteBackupRequestDTO,
  NoteBackupsDTO,
  NoteDTO,
  NoteRecoveryDTO,
  NoteReferencesResponseDTO,
  NoteSearchResponseDTO,
  NoteTreeDTO,
} from "shared/DTO/notes/types.js";
import { requestJson as request } from "src/api/request.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

const BASE = "/api/notes";

export class NotesApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "NotesApiError";
  }
}

/** Sends the JSON headers unless `init` brings its own; a failure keeps its status. */
function requestJson<T>(url: string, failure: string, init?: RequestInit): Promise<T> {
  return request<T>(url, failure, init, async (response, fallback) =>
    new NotesApiError((await writeFailure(response, fallback)).message, response.status));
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
  createNote(path: string, vaultId: string): Promise<NoteDTO> {
    const body: CreateNoteRequestDTO = { path, vaultId };
    return requestJson(BASE + "/note", "Failed to create the note", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  /** Saved notes whose title or text contains `query` (trimmed, 2–200 characters). */
  searchNotes(query: string, signal?: AbortSignal): Promise<NoteSearchResponseDTO> {
    return requestJson(BASE + "/search?q=" + encodeURIComponent(query), "Failed to search the notes", { signal });
  },
  /** Every link in the vault's saved notes. */
  getReferences(signal?: AbortSignal): Promise<NoteReferencesResponseDTO> {
    return requestJson(BASE + "/references", "Failed to check the links", { signal });
  },
  getBackups(signal?: AbortSignal): Promise<NoteBackupsDTO> {
    return requestJson(BASE + "/backups", "Failed to load the backups", { signal });
  },
  /** Answers once the backup is made and verified. The server finishes it even when nobody waits. */
  createBackup(body: CreateNoteBackupRequestDTO): Promise<NoteBackupDTO> {
    return requestJson(BASE + "/backups", "Failed to back up the vault", { method: "POST", body: JSON.stringify(body) });
  },
  /** A damaged backup is an answer, not an error. */
  verifyBackup(body: NoteBackupRequestDTO): Promise<NoteBackupDTO> {
    return requestJson(BASE + "/backups/verify", "Failed to verify the backup", { method: "POST", body: JSON.stringify(body) });
  },
  /** Writes the backup into a new folder of the backup location. */
  recoverBackup(body: NoteBackupRequestDTO): Promise<NoteRecoveryDTO> {
    return requestJson(BASE + "/recovery", "Failed to recover the backup", { method: "POST", body: JSON.stringify(body) });
  },
};
