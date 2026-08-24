import type {
  Dnd5eSource, SourceCreateInput, SourceUpdateInput, VocabularyKind, VocabularyTerm,
  VocabularyTermInput, VocabularyTermUpdateInput,
} from "shared/DTO/dnd5eLibrary/types.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";

/** A refused library write. `count` is how many live records use the code on a 409 "in use". */
export class LibraryHttpError extends Error {
  constructor(message: string, readonly status: number, readonly count?: number) {
    super(message);
    this.name = "LibraryHttpError";
  }
}

const sourcesRoot = "/api/dnd5e/sources";
const vocabularyRoot = "/api/dnd5e/vocabulary";

async function failure(response: Response, fallback: string): Promise<LibraryHttpError> {
  const body: unknown = await response.json().catch(() => ({}));
  const record = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  const message = typeof record.message === "string" && record.message ? record.message : fallback;
  return new LibraryHttpError(message, response.status, typeof record.count === "number" ? record.count : undefined);
}

async function request<T>(
  url: string, fallback: string, options: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: authenticatedJsonHeaders(),
    credentials: "include",
    signal: options.signal,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if (!response.ok) throw await failure(response, fallback);
  return response.status === 204 ? undefined as T : await response.json() as T;
}

const part = encodeURIComponent;
const termUrl = (kind: VocabularyKind, code: string) => `${vocabularyRoot}/${part(kind)}/${part(code)}`;

export const LibraryApi = {
  listSources: async (signal?: AbortSignal) =>
    (await request<{ sources: Dnd5eSource[] }>(sourcesRoot, "Failed to load sources", { signal })).sources,
  createSource: async (input: SourceCreateInput) =>
    (await request<{ source: Dnd5eSource }>(sourcesRoot, "Failed to add the source", { method: "POST", body: input })).source,
  updateSource: async (code: string, input: SourceUpdateInput) =>
    (await request<{ source: Dnd5eSource }>(`${sourcesRoot}/${part(code)}`, "Failed to save the source", { method: "PUT", body: input })).source,
  deleteSource: (code: string) =>
    request<void>(`${sourcesRoot}/${part(code)}`, "Failed to delete the source", { method: "DELETE" }),

  listTerms: async (signal?: AbortSignal) =>
    (await request<{ terms: VocabularyTerm[] }>(vocabularyRoot, "Failed to load the custom lists", { signal })).terms,
  createTerm: async (kind: VocabularyKind, code: string, input: VocabularyTermInput) =>
    (await request<{ term: VocabularyTerm }>(termUrl(kind, code), "Failed to add the term", { method: "POST", body: input })).term,
  updateTerm: async (kind: VocabularyKind, code: string, input: VocabularyTermUpdateInput) =>
    (await request<{ term: VocabularyTerm }>(termUrl(kind, code), "Failed to save the term", { method: "PUT", body: input })).term,
  deleteTerm: (kind: VocabularyKind, code: string) =>
    request<void>(termUrl(kind, code), "Failed to delete the term", { method: "DELETE" }),
};
