/** The source registry, the custom lists (vocabulary) and the printed core rules. All are global, not scoped by campaign or viewer. */
export const LIBRARY_KEYS = {
  all: ["dnd5e", "library"] as const,
  sources: () => [...LIBRARY_KEYS.all, "sources"] as const,
  vocabulary: () => [...LIBRARY_KEYS.all, "vocabulary"] as const,
  /** One batch of rule mentions, each `kind|name|source` in lower case. */
  rules: (refs: readonly string[]) => [...LIBRARY_KEYS.all, "rules", refs] as const,
};
