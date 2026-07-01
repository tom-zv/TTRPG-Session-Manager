export const NOTE_KEYS = {
  all: ["notes"] as const,
  tree: () => [...NOTE_KEYS.all, "tree"] as const,
  note: (path: string) => [...NOTE_KEYS.all, "note", path] as const,
  audioFolders: () => [...NOTE_KEYS.all, "audioFolders"] as const,
  audioFiles: () => [...NOTE_KEYS.all, "audioFiles"] as const,
};
