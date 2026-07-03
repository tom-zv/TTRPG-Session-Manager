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
}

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
