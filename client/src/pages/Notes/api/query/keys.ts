export const NOTE_KEYS = {
  all: ["notes"] as const,
  tree: () => [...NOTE_KEYS.all, "tree"] as const,
  note: (path: string) => [...NOTE_KEYS.all, "note", path] as const,
  allVersions: () => [...NOTE_KEYS.all, "versions"] as const,
  versions: (path: string) => [...NOTE_KEYS.allVersions(), path] as const,
  /** Apart from the lists: a version's text never changes. */
  version: (path: string, id: string) => [...NOTE_KEYS.all, "version", path, id] as const,
  searches: () => [...NOTE_KEYS.all, "search"] as const,
  search: (query: string) => [...NOTE_KEYS.searches(), query] as const,
  allReferences: () => [...NOTE_KEYS.all, "references"] as const,
  allBackups: () => [...NOTE_KEYS.all, "backups"] as const,
  backups: (vaultId: string | null) => [...NOTE_KEYS.allBackups(), vaultId] as const,
  operations: () => [...NOTE_KEYS.all, "operations"] as const,
  trash: (vaultId: string | null) => [...NOTE_KEYS.all, "trash", vaultId] as const,
  images: (vaultId: string | null) => [...NOTE_KEYS.all, "images", vaultId] as const,
  references: (vaultId: string) => [...NOTE_KEYS.allReferences(), vaultId] as const,
};
