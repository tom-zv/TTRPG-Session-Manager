export interface NoteTreeEntryDTO {
  /** Vault-relative POSIX path, e.g. "Campaign/Session 3.md". */
  path: string;
}

export interface NoteTreeDTO {
  /** False when NOTES_VAULT_DIR is not set; the lists are then empty. */
  configured: boolean;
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
