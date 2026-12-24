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
  /** `NoteTreeDTO.vaultId` of the list the path was chosen from; 412 when another vault is open now. */
  vaultId: string;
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
