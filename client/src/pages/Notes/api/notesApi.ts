import type {
  CreateNoteBackupRequestDTO,
  CreateNoteRequestDTO,
  NoteBackupDTO,
  NoteBackupRequestDTO,
  NoteBackupsDTO,
  NoteChangesDTO,
  NoteChangesRequestDTO,
  NoteConflictCode,
  NoteDTO,
  NoteImagesDTO,
  NoteObsidianConnectionDTO,
  NoteOperationDTO,
  NoteOperationPreviewDTO,
  NoteOperationPreviewRequestDTO,
  NoteOperationRecoveryRequestDTO,
  NoteOperationRequestDTO,
  NoteOperationsDTO,
  NotePathDTO,
  NotePathRequestDTO,
  NoteRecoveryDTO,
  NoteReferencesResponseDTO,
  NoteSaveDTO,
  NoteSaveReason,
  NoteSearchResponseDTO,
  NoteTrashDTO,
  NoteTreeDTO,
  NoteVersionsDTO,
  NoteVersionTextDTO,
} from "shared/DTO/notes/types.js";
import { readFailure, requestJson as request } from "src/api/request.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";

const BASE = "/api/notes";

export class NotesApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: NoteConflictCode | null = null) {
    super(message);
    this.name = "NotesApiError";
  }
}

const CODES: readonly unknown[] = ["exists", "vault-busy", "backup-running", "look-again", "blocked"] satisfies NoteConflictCode[];
const isCode = (value: unknown): value is NoteConflictCode => CODES.includes(value);

/** Sends the JSON headers unless `init` brings its own; a failure keeps its status and code. */
function requestJson<T>(url: string, failure: string, init?: RequestInit): Promise<T> {
  return request<T>(url, failure, init, async (response, fallback) => {
    const { message, body } = await readFailure(response, fallback);
    return new NotesApiError(message, response.status, isCode(body.code) ? body.code : null);
  });
}

export const NotesApi = {
  getTree(signal?: AbortSignal): Promise<NoteTreeDTO> {
    return requestJson(BASE + "/tree", "Failed to load the notes tree", { signal });
  },
  /** What is different on disk since the last answer. It can wait for a look at the whole vault. */
  checkChanges(body: NoteChangesRequestDTO, signal?: AbortSignal): Promise<NoteChangesDTO> {
    return requestJson(BASE + "/changes", "Failed to look for changes", { method: "POST", body: JSON.stringify(body), signal });
  },
  getNote(path: string, signal?: AbortSignal): Promise<NoteDTO> {
    return requestJson(BASE + "/note?path=" + encodeURIComponent(path), "Failed to load the note", { signal });
  },
  /** Replaces the note if it still has the content `baseHash` was read from; otherwise 412. */
  saveNote(path: string, content: string, baseHash: string, reason: NoteSaveReason = "save"): Promise<NoteSaveDTO> {
    return requestJson(BASE + "/note?path=" + encodeURIComponent(path) + "&reason=" + reason, "Failed to save the note", {
      method: "PUT",
      headers: {
        ...authenticatedJsonHeaders(),
        "Content-Type": "text/markdown; charset=utf-8",
        "If-Match": '"' + baseHash + '"',
      },
      body: content,
    });
  },
  /** The texts the note had before saves of the app replaced them, newest first. */
  getVersions(path: string, signal?: AbortSignal): Promise<NoteVersionsDTO> {
    return requestJson(BASE + "/versions?path=" + encodeURIComponent(path), "Failed to load the history", { signal });
  },
  getVersion(path: string, id: string, signal?: AbortSignal): Promise<NoteVersionTextDTO> {
    return requestJson(BASE + "/versions/" + encodeURIComponent(id) + "?path=" + encodeURIComponent(path), "Failed to load this version", { signal });
  },
  /** Creates an empty note; 409 when anything already has that name, 404 when its folder does not exist. */
  createNote(path: string, vaultId: string): Promise<NoteDTO> {
    const body: CreateNoteRequestDTO = { path, vaultId };
    return requestJson(BASE + "/note", "Failed to create the note", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  /** Makes an empty folder in an existing one; 409 when anything already has that name. */
  createFolder(body: NotePathRequestDTO): Promise<NotePathDTO> {
    return requestJson(BASE + "/folder", "Failed to create the folder", { method: "POST", body: JSON.stringify(body) });
  },
  /** Copies the note beside itself and answers the copy's path. */
  duplicateNote(body: NotePathRequestDTO): Promise<NotePathDTO> {
    return requestJson(BASE + "/note/duplicate", "Failed to duplicate the note", { method: "POST", body: JSON.stringify(body) });
  },
  /** How the last change to the vault's structure stands, and what is missing to make one. */
  getOperations(signal?: AbortSignal): Promise<NoteOperationsDTO> {
    return requestJson(BASE + "/operations", "Failed to read how the last change went", { signal });
  },
  /** Asks Obsidian whether it can be used, which may start it. */
  checkConnection(vaultId: string): Promise<NoteObsidianConnectionDTO> {
    return requestJson(BASE + "/operations/connection", "Failed to check the connection", { method: "POST", body: JSON.stringify({ vaultId }) });
  },
  /** What a move, a removal or a restore would do; nothing is changed. */
  previewOperation(body: NoteOperationPreviewRequestDTO, signal?: AbortSignal): Promise<NoteOperationPreviewDTO> {
    return requestJson(BASE + "/operations/preview", "Failed to check the links", { method: "POST", body: JSON.stringify(body), signal });
  },
  /** Starts the previewed change. The server finishes it even when nobody waits. */
  commitOperation(body: NoteOperationRequestDTO): Promise<NoteOperationDTO> {
    return requestJson(BASE + "/operations/commit", "Failed to start the change", { method: "POST", body: JSON.stringify(body) });
  },
  recoverOperation(body: NoteOperationRecoveryRequestDTO): Promise<NoteOperationDTO> {
    return requestJson(BASE + "/operations/recover", "Failed to recover the vault", { method: "POST", body: JSON.stringify(body) });
  },
  /** What was removed from the vault, from its records alone. */
  getTrash(signal?: AbortSignal): Promise<NoteTrashDTO> {
    return requestJson(BASE + "/trash", "Failed to load the trash", { signal });
  },
  /** Every image and where it is used, which reads every note. */
  getImages(signal?: AbortSignal): Promise<NoteImagesDTO> {
    return requestJson(BASE + "/images", "Failed to look for images", { signal });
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
