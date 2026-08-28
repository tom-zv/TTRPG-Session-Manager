import { QueryClient } from "@tanstack/react-query";
import type { Dnd5eSource, VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { setActiveQueryClient } from "src/QueryProvider.js";
import { builtInTermRows } from "src/test/msw/handlers.js";
import { LIBRARY_KEYS } from "../../api/query/libraryKeys.js";

/**
 * Loads the library into the cache the editors' field specs read, as the editors' queries would:
 * the built-in terms plus `custom` ones, and the registered `sources`.
 */
export function loadLibrary(custom: Array<Pick<VocabularyTerm, "kind" | "code" | "label">> = [], sources: Dnd5eSource[] = []) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(LIBRARY_KEYS.vocabulary(), [
    ...builtInTermRows(),
    ...custom.map((term, position) => ({ ...term, builtIn: false, position: 1000 + position })),
  ]);
  queryClient.setQueryData(LIBRARY_KEYS.sources(), sources);
  setActiveQueryClient(queryClient);
  return queryClient;
}

export const homebrewSource = (code: string, name: string): Dnd5eSource => ({
  code, name, kind: "homebrew", edition: null, createdAt: "2026-01-01T00:00:00.000Z", recordCount: 0,
});
