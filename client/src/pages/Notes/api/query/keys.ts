export const NOTE_KEYS = {
  all: ["notes"] as const,
  tree: () => [...NOTE_KEYS.all, "tree"] as const,
  note: (path: string) => [...NOTE_KEYS.all, "note", path] as const,
  searches: () => [...NOTE_KEYS.all, "search"] as const,
  search: (query: string) => [...NOTE_KEYS.searches(), query] as const,
};
