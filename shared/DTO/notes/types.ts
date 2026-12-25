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
  /** A target the app cannot check: a PDF, canvas or other file, or a path out of the vault. */
  | "unsupported";

/** One occurrence of a link in a note. */
export interface NoteReferenceDTO {
  /** The vault-relative path of the note holding the link. */
  path: string;
  /** One-based source line. */
  line: number;
  syntax: "wikilink" | "embed" | "markdown" | "markdown-image";
  kind: "note" | "image" | "file";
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
  /** ISO time of the last check. */
  checkedAt: string;
  result: "verified" | "damaged";
  /** Files of this backup whose stored bytes are missing or wrong. 0 when its file list is damaged. */
  damagedFiles: number;
  /** The first of those files, vault-relative. */
  damagedPaths: string[];
}

/** `before-change`: made before notes or folders were moved. `other`: a reason this version of the app does not know. The backup is as good as any. */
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

/** Body of `POST /api/notes/operations/preview`. */
export interface NoteOperationPreviewRequestDTO {
  vaultId: string;
  kind: "move";
  /** A note, an image, another visible file, or a folder. */
  source: string;
  /** The whole new path, so a rename and a move are the same request. */
  destination: string;
}

export interface NoteFileMoveDTO {
  from: string;
  to: string;
}

/** What a change would do. Nothing was written to the vault. */
export interface NoteOperationPreviewDTO {
  /** Opaque; `POST /api/notes/operations/commit` takes it. */
  id: string;
  source: string;
  destination: string;
  moves: NoteFileMoveDTO[];
  /** The links that will be rewritten. */
  updates: NoteOperationLinkDTO[];
  /** The notes and canvases that move or may be rewritten, by the path they have now. */
  affected: string[];
  warnings: NoteOperationIssueDTO[];
  /** With any of these the change cannot be started. */
  blockers: NoteOperationIssueDTO[];
  /** Whether the first blockers are about the setup or Obsidian and not about this change. */
  needsSetup: boolean;
}

/** Body of `POST /api/notes/operations/commit`. Sent again it answers the state and starts nothing. */
export interface NoteOperationRequestDTO {
  vaultId: string;
  operationId: string;
}

/** `check`: compare again. `restore`: put everything back. `keep`: leave it and close the operation. */
export type NoteOperationRecovery = "check" | "restore" | "keep";

/** Body of `POST /api/notes/operations/recover`. */
export interface NoteOperationRecoveryRequestDTO extends NoteOperationRequestDTO {
  action: NoteOperationRecovery;
}

export type NoteOperationPhase = "checking" | "backup" | "moving" | "verifying" | "restoring";

export interface NoteOperationDTO {
  id: string;
  source: string;
  destination: string;
  state: NoteOperationState;
  /** Null unless it is running. */
  phase: NoteOperationPhase | null;
  filesDone: number;
  filesTotal: number;
  moves: NoteFileMoveDTO[];
  startedAt: string;
  finishedAt: string | null;
  /** The backup made before anything moved; its files hold every old text. */
  backupId: string | null;
  /** Links that lead to a moved file, or stand in one, and were found to lead where they did. */
  linksChecked: number;
  /** Why it stopped, when it did not go through. */
  message: string | null;
  /** What is not as it should be, and for `accepted` the links that are broken now. */
  problems: NoteOperationIssueDTO[];
}

/** Answer of `GET /api/notes/operations`. Reading it never starts Obsidian. */
export interface NoteOperationsDTO {
  vaultId: string;
  /** Why notes and folders cannot be moved here; empty when they can, as far as is known without asking Obsidian. */
  setupProblems: string[];
  /** The one that runs or waits for the GM, else the last one. */
  operation: NoteOperationDTO | null;
}

/** Answer of `POST /api/notes/operations/connection`, which asks Obsidian and may start it. */
export interface NoteObsidianConnectionDTO {
  /** Null when Obsidian answers and has this vault open. */
  problem: string | null;
}
