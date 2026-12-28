export interface NoteTreeEntryDTO {
  /** Vault-relative POSIX path, e.g. "Campaign/Session 3.md". */
  path: string;
}

export interface NoteTreeDTO {
  /** False when NOTES_VAULT_DIR is not set; the lists are then empty. */
  configured: boolean;
  /**
   * Opaque, stable identity of the configured vault (sha256 hex derived from its canonical root).
   * The same root always gives the same id; it never reveals the path. Null when not configured.
   */
  vaultId: string | null;
  /** Markdown notes, sorted by path (case-insensitive). */
  notes: NoteTreeEntryDTO[];
  /** Every visible folder, empty ones too, sorted. A server from before folders were listed leaves it out. */
  folders?: string[];
  /** Image attachments the viewer may show (ASSET_EXTENSIONS), sorted. */
  assets: string[];
  /** The PDFs, sorted. A server from before they were listed leaves it out. */
  pdfs?: string[];
  /** True when more than MAX_TREE_NOTES notes exist and the list was cut. */
  truncated: boolean;
}

export interface NoteDTO {
  path: string;
  /** The file's text, byte-exact (BOM and line endings kept). */
  content: string;
  /** sha256 of the file bytes, lowercase hex. Sent back as If-Match when saving. */
  hash: string;
}

/** How many open notes `POST /api/notes/changes` looks at on every call. */
export const MAX_OPEN_NOTES = 40;

/** Body of `POST /api/notes/changes`. */
export interface NoteChangesRequestDTO {
  /** From the last answer, unchanged; left out on the first call. */
  cursor?: string;
  /** The notes the GM has open, looked at on every call; at most `MAX_OPEN_NOTES`. */
  open: string[];
}

/** Answer of `POST /api/notes/changes`: what is different on disk since `cursor`, the app's own saves included. */
export interface NoteChangesDTO {
  vaultId: string;
  /** Opaque. Send it back on the next call. */
  cursor: string;
  /** Files only. */
  changed: string[];
  /** Files and folders. A note can be `removed` in one answer and `added` in the next. */
  added: string[];
  /** Files and folders. */
  removed: string[];
  /** The lists cannot be given in full: read everything again. The lists are empty then. */
  rescan: boolean;
}

/** What a save is for: the `reason` query value of `PUT /api/notes/note`, `save` when it is left out. */
export type NoteSaveReason = "save" | "autosave" | "cue" | "restore";

/** Answer of `PUT /api/notes/note`: the note as it is now. */
export interface NoteSaveDTO extends NoteDTO {
  /** Why the text it replaced was not kept in the note's history. The save itself worked. */
  historyProblem: string | null;
}

/** A text a note had until the app replaced it. */
export interface NoteVersionDTO {
  /** Opaque. */
  id: string;
  /** When it was replaced, ISO 8601. */
  at: string;
  /** What replaced it. `agent`: an AI agent, which writes by itself. */
  reason: NoteSaveReason | "before-change" | "agent";
  /** Bytes. */
  size: number;
  /** Another program had written it. False when that is not known. */
  outside: boolean;
}

/** Answer of `GET /api/notes/versions?path=`. */
export interface NoteVersionsDTO {
  /** Newest first. */
  versions: NoteVersionDTO[];
  /** Why nothing is kept: there is no usable backup folder. */
  problem: string | null;
}

/** Answer of `GET /api/notes/versions/:id?path=`. */
export interface NoteVersionTextDTO {
  id: string;
  /** Byte-exact, as in `NoteDTO`. */
  content: string;
}

/** Body of `POST /api/notes/note`: the vault-relative path of the new, empty note. */
export interface CreateNoteRequestDTO {
  path: string;
  /** `NoteTreeDTO.vaultId` of the list the path was chosen from; 412 when another vault is open now. */
  vaultId: string;
}

/** Body of `POST /api/notes/folder` (the new folder) and `POST /api/notes/note/duplicate` (the note to copy). */
export interface NotePathRequestDTO {
  path: string;
  /** As in `CreateNoteRequestDTO`. */
  vaultId: string;
}

/** Their answer: the vault-relative path of what was made. */
export interface NotePathDTO {
  path: string;
}

/**
 * `code` in the body of a 409, where the status alone does not say what is in the way:
 * `exists`: something already has that name. `vault-busy`: the vault is being reorganised, nothing was
 * written and the same request can be sent again. `backup-running`: a backup, check or recovery runs.
 * `look-again`: the vault is not as the preview showed it. `blocked`: something keeps the change from starting.
 */
export type NoteConflictCode = "exists" | "vault-busy" | "backup-running" | "look-again" | "blocked";

/** Answer of `POST /api/notes/asset?note=`: the vault-relative path of the stored image. */
export interface NoteAssetUploadDTO {
  path: string;
}

export interface NoteSearchHitDTO {
  /** Vault-relative note path. */
  path: string;
  /** One-based Markdown source line of the match; 1 for a title match. */
  line: number;
  /** Short plain-text context around the match, whitespace collapsed. */
  excerpt: string;
}

/** Answer of `GET /api/notes/search?q=`. */
export interface NoteSearchResponseDTO {
  /** At most one hit per note: title matches first, then body matches, each in path order. */
  hits: NoteSearchHitDTO[];
  /** True when the note list or the hit list was cut, so some matches may be missing. */
  truncated: boolean;
  /** Notes that could not be searched (vanished, unreadable or over the size limit). */
  skipped: number;
}

export type NoteReferenceStatus =
  | "resolved"
  /** Could mean any of `candidates`. The reader asks; an image embed shows the first. */
  | "ambiguous"
  /** No such note or image. */
  | "missing"
  /** The note exists but has no such heading or block. Underlined (setext) headings are not found. */
  | "missing-anchor"
  /** The note exists but could not be read, so its heading or block was not looked for. */
  | "unchecked"
  /** A target the app cannot check: a canvas or other file, or a path out of the vault. */
  | "unsupported";

/** One occurrence of a link in a note. */
export interface NoteReferenceDTO {
  /** The vault-relative path of the note holding the link. */
  path: string;
  /** One-based source line. */
  line: number;
  syntax: "wikilink" | "embed" | "markdown" | "markdown-image";
  kind: "note" | "image" | "pdf" | "file";
  /** As written, without `#…`; empty for a link within its own note. */
  target: string;
  /** What follows `#`: a heading chain or a `^block` ID. */
  fragment?: string;
  status: NoteReferenceStatus;
  /** The vault path the link leads to, when it leads to one. */
  resolved?: string;
  /** The vault paths an ambiguous link could mean. */
  candidates?: string[];
  /** Short plain-text context around the link, whitespace collapsed. */
  excerpt: string;
}

/** Link syntax the app recognises but does not check. */
export interface NoteUnsupportedReferenceDTO {
  path: string;
  line: number;
  syntax: "frontmatter" | "html" | "reference-definition";
  excerpt: string;
}

/** Answer of `GET /api/notes/references`: every link in the vault's saved notes. */
export interface NoteReferencesResponseDTO {
  /** The vault that was read, as `NoteTreeDTO.vaultId`. */
  vaultId: string;
  /** In note path order, then source order. */
  references: NoteReferenceDTO[];
  unsupported: NoteUnsupportedReferenceDTO[];
  /** False when any of the three counts below is above zero: links may then be missing or look broken. */
  complete: boolean;
  /** Notes past the list's limit. */
  omittedNotes: number;
  unlistedFolders: number;
  /** Notes that could not be read (vanished, unreadable or over the size limit). */
  skippedNotes: number;
}

/** What a backup of the vault leaves out: links are never followed, hidden names never read. */
export interface NoteBackupExclusionsDTO {
  /** Files and folders whose name starts with a dot. A hidden folder counts once. */
  hidden: number;
  symlinks: number;
  /** The first of the symlinks, vault-relative. */
  symlinkPaths: string[];
  /** Sockets, pipes and other entries that are neither files nor folders. */
  special: number;
}

export interface NoteBackupCheckDTO {
  /** The server could not save this result and may forget it on restart. */
  unsaved?: true;
  /** ISO time of the last check. */
  checkedAt: string;
  result: "verified" | "damaged";
  /** Files of this backup whose stored bytes are missing or wrong. 0 when its file list is damaged. */
  damagedFiles: number;
  /** The first of those files, vault-relative. */
  damagedPaths: string[];
}

/** `before-change`: made before notes or folders were moved, trashed or restored. `other`: a reason this version of the app does not know. The backup is as good as any. */
export type NoteBackupReason = "manual" | "daily" | "before-change" | "other";

export interface NoteBackupDTO {
  /** Opaque. */
  id: string;
  /** ISO time at which the vault was as this backup holds it. */
  takenAt: string;
  /** Null when the backup's own file list is damaged, and then nothing else is known about it. */
  contents: {
    reason: NoteBackupReason;
    files: number;
    folders: number;
    bytes: number;
    excluded: NoteBackupExclusionsDTO;
  } | null;
  /** Null when it has no recorded check. */
  check: NoteBackupCheckDTO | null;
}

export interface NoteBackupRunningDTO {
  kind: "backup" | "daily" | "verify" | "recovery";
  /** The backup being verified or recovered. */
  backupId: string | null;
  filesDone: number;
  /** 0 until the files are counted. */
  filesTotal: number;
}

/** Answer of `GET /api/notes/backups`. It never holds an absolute path of the server. */
export interface NoteBackupsDTO {
  /** The vault the backups belong to. Null when it is missing and no backup of it was found. */
  vaultId: string | null;
  /** False when the vault's folder is missing: its backups can still be verified and recovered. */
  vaultAvailable: boolean;
  location: "ready" | "unset" | "unusable";
  /** Why the location cannot be used. */
  locationProblem: string | null;
  running: NoteBackupRunningDTO | null;
  /** The last failure of the daily backup, until a backup succeeds. */
  dailyFailure: { failedAt: string; message: string } | null;
  /** Bytes all backups of this vault take together; equal files are stored once. */
  storedBytes: number;
  /** Newest first. */
  backups: NoteBackupDTO[];
}

/** Body of `POST /api/notes/backups`. 412 when another vault is open now. */
export interface CreateNoteBackupRequestDTO {
  vaultId: string;
}

/** Body of `POST /api/notes/backups/verify` and `POST /api/notes/recovery`. */
export interface NoteBackupRequestDTO {
  vaultId: string;
  backupId: string;
}

/** Answer of `POST /api/notes/recovery`. */
export interface NoteRecoveryDTO {
  /** The new folder, relative to the backup location. */
  folder: string;
  files: number;
  folders: number;
  bytes: number;
}

/** Who moves files and repairs the links to them: the desktop app through its command line, or this app itself. */
export type NoteMover = "obsidian" | "app";

/** How a change to the vault's structure stands. */
export type NoteOperationState =
  | "running"
  /** Done, and the files on disk were compared with what was expected. */
  | "verified"
  /** Stopped before anything moved. The vault is as it was. */
  | "failed"
  /** Something is not as expected. Nothing else can be reorganised until the GM decides. */
  | "needs-recovery"
  /** Every file is back where and as it was. */
  | "restored"
  /** The GM kept the vault as the operation left it. */
  | "accepted";

/** Where a link stands, with a little text around it. */
export interface NoteOperationLinkDTO {
  path: string;
  /** One-based source line; 0 for a canvas, which has no lines to go to. */
  line: number;
  excerpt: string;
}

export interface NoteOperationIssueDTO {
  message: string;
  links: NoteOperationLinkDTO[];
}

/** A change to the vault's structure, as the GM asks for it. */
export type NoteChangeDTO =
  | {
    kind: "move";
    /** A note, an image, another visible file, or a folder. */
    source: string;
    /** The whole new path, so a rename and a move are the same request. */
    destination: string;
  }
  /** 1 to MAX_TRASH_SOURCES files and folders, none inside another. */
  | { kind: "trash"; sources: string[] }
  /** `NoteTrashEntryDTO.id`. */
  | { kind: "restore"; entryId: string };

export const MAX_TRASH_SOURCES = 100;

/** Body of `POST /api/notes/operations/preview`. */
export type NoteOperationPreviewRequestDTO = { vaultId: string } & NoteChangeDTO;

export interface NoteFileMoveDTO {
  from: string;
  to: string;
}

/** `file`: any other visible file, for example a PDF or a canvas. */
export type NoteEntryKind = "note" | "image" | "file" | "folder";

/** A file or folder that goes to the trash or comes back, with what it holds. A file counts itself. */
export interface NoteEntrySummaryDTO {
  path: string;
  kind: NoteEntryKind;
  notes: number;
  images: number;
  /** Files that are neither. */
  others: number;
  /** Folders inside a folder. */
  folders: number;
}

interface NoteOperationPreviewBase {
  /** Opaque; `POST /api/notes/operations/commit` takes it. */
  id: string;
  /** The files that move, go or may be rewritten, by the path they have now. */
  affected: string[];
  warnings: NoteOperationIssueDTO[];
  /** With any of these the change cannot be started. */
  blockers: NoteOperationIssueDTO[];
  /** Whether the first blockers are about the setup or Obsidian and not about this change. */
  needsSetup: boolean;
}

export interface NoteMovePreviewDTO extends NoteOperationPreviewBase {
  kind: "move";
  source: string;
  destination: string;
  moves: NoteFileMoveDTO[];
  /** The links that will be rewritten. */
  updates: NoteOperationLinkDTO[];
}

export interface NoteTrashPreviewDTO extends NoteOperationPreviewBase {
  kind: "trash" | "restore";
  entries: NoteEntrySummaryDTO[];
  /** For `trash` the links that will be broken, for `restore` those that will work again. */
  links: NoteOperationLinkDTO[];
}

/** What a change would do. Nothing was written to the vault. */
export type NoteOperationPreviewDTO = NoteMovePreviewDTO | NoteTrashPreviewDTO;

/** Body of `POST /api/notes/operations/commit`. Sent again it answers the state and starts nothing. */
export interface NoteOperationRequestDTO {
  vaultId: string;
  operationId: string;
}

/** `check`: compare again. `restore`: put everything back as it was before. `keep`: leave it and close the operation. */
export type NoteOperationRecovery = "check" | "restore" | "keep";

/** Body of `POST /api/notes/operations/recover`. */
export interface NoteOperationRecoveryRequestDTO extends NoteOperationRequestDTO {
  action: NoteOperationRecovery;
}

/** `moving`: the change itself, of any kind. */
export type NoteOperationPhase = "checking" | "backup" | "moving" | "verifying" | "restoring";

interface NoteOperationBase {
  id: string;
  state: NoteOperationState;
  /** Null unless it is running. */
  phase: NoteOperationPhase | null;
  filesDone: number;
  filesTotal: number;
  startedAt: string;
  finishedAt: string | null;
  /** The backup made before anything changed; its files hold every old text. */
  backupId: string | null;
  /** Links that lead to a moved file, or stand in one, and were found to lead where they did. */
  linksChecked: number;
  /** Why it stopped, when it did not go through. */
  message: string | null;
  /** What is not as it should be, and for `accepted` the links that are broken now. */
  problems: NoteOperationIssueDTO[];
}

export interface NoteMoveOperationDTO extends NoteOperationBase {
  kind: "move";
  source: string;
  destination: string;
  moves: NoteFileMoveDTO[];
}

export interface NoteTrashOperationDTO extends NoteOperationBase {
  kind: "trash" | "restore";
  /** The trash entries that are made or restored, by their path in the vault. */
  entries: { id: string; path: string }[];
}

export type NoteOperationDTO = NoteMoveOperationDTO | NoteTrashOperationDTO;

/** Answer of `GET /api/notes/operations`. Reading it never starts Obsidian. */
export interface NoteOperationsDTO {
  vaultId: string;
  /** Who would carry out a move now. Null when the setting holds something else, which `setupProblems` names. */
  mover: NoteMover | null;
  /** Why notes and folders cannot be moved here; empty when they can, as far as is known without asking Obsidian. */
  setupProblems: string[];
  /** Why nothing can go to the trash or come back; only the backup folder matters for that. */
  trashProblems: string[];
  /** The one that runs or waits for the GM, else the last one. */
  operation: NoteOperationDTO | null;
}

/** Something in the trash, which is kept in the backup folder. */
export interface NoteTrashEntryDTO extends NoteEntrySummaryDTO {
  /** Opaque. */
  id: string;
  /** ISO time. */
  trashedAt: string;
  bytes: number;
  /** Notes and canvases that linked to it when it went. */
  linkedFrom: number;
}

/** Answer of `GET /api/notes/trash`. */
export interface NoteTrashDTO {
  vaultId: string;
  /** Newest first. */
  entries: NoteTrashEntryDTO[];
  /** Entries whose record cannot be read. */
  unreadable: number;
}

export interface NoteImageDTO {
  path: string;
  size: number;
  /** ISO time. */
  modifiedAt: string;
  /** Every link that leads to it, or may. */
  uses: NoteOperationLinkDTO[];
}

/** Answer of `GET /api/notes/images`. */
export interface NoteImagesDTO {
  vaultId: string;
  /** In path order. */
  images: NoteImageDTO[];
  /** False when something could not be read: an image without uses may then be used all the same. */
  complete: boolean;
  /** What could not be read. */
  incompleteReason: string | null;
}

/** Answer of `POST /api/notes/operations/connection`, which asks Obsidian and may start it. */
export interface NoteObsidianConnectionDTO {
  /** Null when Obsidian answers and has this vault open. */
  problem: string | null;
}
