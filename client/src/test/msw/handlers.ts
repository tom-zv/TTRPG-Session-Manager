import { http, HttpResponse, type JsonBodyType } from "msw";
import { BUILT_IN_VOCABULARY, type VocabularyKind, type VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";

/** The built-in terms as the server seeds them (code, capitalized label, seeded position). */
export const builtInTermRows = (): VocabularyTerm[] =>
  (Object.keys(BUILT_IN_VOCABULARY) as VocabularyKind[]).flatMap(kind =>
    BUILT_IN_VOCABULARY[kind].map((code, position) => ({
      kind, code, label: code.charAt(0).toUpperCase() + code.slice(1), builtIn: true, position,
    })));

/**
 * Default handlers shared by every client test. Keep this near-empty: tests declare the requests they
 * expect with `server.use(http.get("/api/...", () => json(...)))`. The two library lists are the
 * exception: every Compendium editor reads them on mount, and a test that cares serves its own.
 */
export const handlers = [
  http.get("/api/dnd5e/vocabulary", () => HttpResponse.json({ terms: builtInTermRows() })),
  http.get("/api/dnd5e/sources", () => HttpResponse.json({ sources: [] })),
];

/** A JSON success response. */
export const json = <T extends JsonBodyType>(body: T, status = 200) => HttpResponse.json(body, { status });

/** An error response in the shape the API modules read: `{ message }`. */
export const apiError = (status: number, message: string) => HttpResponse.json({ message }, { status });

/** The item list as the Items page reads it and as the item picker does. */
export const ITEM_LISTS = /\/api\/dnd5e\/items(?:\/rows)?$/;
