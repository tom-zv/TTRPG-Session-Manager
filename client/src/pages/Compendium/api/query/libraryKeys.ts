/** The source registry and the custom lists (vocabulary). Both are global, not scoped by campaign or viewer. */
export const LIBRARY_KEYS = {
  all: ["dnd5e", "library"] as const,
  sources: () => [...LIBRARY_KEYS.all, "sources"] as const,
  vocabulary: () => [...LIBRARY_KEYS.all, "vocabulary"] as const,
};
