import type {
  Dnd5eSource, RuleRef, RuleResolveResult, SourceCreateInput, SourceUpdateInput, VocabularyKind, VocabularyTerm,
  VocabularyTermInput, VocabularyTermUpdateInput,
} from "shared/DTO/dnd5eLibrary/types.js";
import { readFailure, requestJson } from "src/api/request.js";

/** A refused library write. `count` is how many live records use the code on a 409 "in use". */
export class LibraryHttpError extends Error {
  constructor(message: string, readonly status: number, readonly count?: number) {
    super(message);
    this.name = "LibraryHttpError";
  }
}

const sourcesRoot = "/api/dnd5e/sources";
const rulesRoot = "/api/dnd5e/rules";
const vocabularyRoot = "/api/dnd5e/vocabulary";

async function failure(response: Response, fallback: string): Promise<LibraryHttpError> {
  const { message, body } = await readFailure(response, fallback);
  return new LibraryHttpError(message, response.status, typeof body.count === "number" ? body.count : undefined);
}

function request<T>(
  url: string, fallback: string, options: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return requestJson<T>(url, fallback, {
    method: options.method ?? "GET",
    signal: options.signal,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }, failure);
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

  resolveRules: (refs: readonly RuleRef[], signal?: AbortSignal) =>
    request<RuleResolveResult>(`${rulesRoot}/resolve`, "Failed to load the rules text", { method: "POST", body: { refs }, signal }),

  listTerms: async (signal?: AbortSignal) =>
    (await request<{ terms: VocabularyTerm[] }>(vocabularyRoot, "Failed to load the custom lists", { signal })).terms,
  createTerm: async (kind: VocabularyKind, code: string, input: VocabularyTermInput) =>
    (await request<{ term: VocabularyTerm }>(termUrl(kind, code), "Failed to add the term", { method: "POST", body: input })).term,
  updateTerm: async (kind: VocabularyKind, code: string, input: VocabularyTermUpdateInput) =>
    (await request<{ term: VocabularyTerm }>(termUrl(kind, code), "Failed to save the term", { method: "PUT", body: input })).term,
  deleteTerm: (kind: VocabularyKind, code: string) =>
    request<void>(termUrl(kind, code), "Failed to delete the term", { method: "DELETE" }),
};
