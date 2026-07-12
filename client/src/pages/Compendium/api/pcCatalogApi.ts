import type {
  PcCatalogCreateInput, PcCatalogOptionDetail, PcCatalogOptionInput, PcCatalogPage, PcCatalogQuery,
  PcCatalogVisibilityInput,
} from "shared/DTO/pcCatalog/types.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { WriteValidationError, writeFailure } from "src/api/writeFailure.js";

export class PcCatalogHttpError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: WriteIssue[]) {
    super(message);
    this.name = "PcCatalogHttpError";
  }
}

const root = "/api/dnd5e/pc-options";

function url(path: string, query: PcCatalogQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return `${root}${path}${search ? `?${search}` : ""}`;
}

async function request<T>(path: string, query: PcCatalogQuery, options: {
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  signal?: AbortSignal;
} = {}): Promise<T | null> {
  const response = await fetch(url(path, query), {
    method: options.method ?? "GET",
    headers: authenticatedJsonHeaders(),
    credentials: "include",
    signal: options.signal,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if ([401, 403, 404].includes(response.status) && (options.method ?? "GET") === "GET") return null;
  if (!response.ok) {
    const error = await writeFailure(response, "Failed to access PC options");
    throw new PcCatalogHttpError(
      error.message, response.status, error instanceof WriteValidationError ? error.issues : undefined,
    );
  }
  return await response.json() as T;
}

async function write<T>(path: string, campaignId: number | null, method: "POST" | "PUT", body: unknown): Promise<T> {
  const answer = await request<T>(path, campaignId === null ? {} : { campaignId }, { method, body });
  if (answer === null) throw new Error("The PC option response was empty.");
  return answer;
}

export const PcCatalogApi = {
  list: (query: PcCatalogQuery, signal?: AbortSignal) => request<PcCatalogPage>("", query, { signal }),
  detail: (id: number, campaignId: number | null, signal?: AbortSignal) =>
    request<PcCatalogOptionDetail>(`/${id}`, campaignId === null ? {} : { campaignId }, { signal }),
  create: (campaignId: number | null, input: PcCatalogCreateInput) =>
    write<PcCatalogOptionDetail>("", campaignId, "POST", input),
  update: (campaignId: number | null, id: number, input: PcCatalogOptionInput) =>
    write<PcCatalogOptionDetail>(`/${id}`, campaignId, "PUT", input),
  setVisibility: (campaignId: number | null, id: number, input: PcCatalogVisibilityInput) =>
    write<PcCatalogOptionDetail>(`/${id}/visibility`, campaignId, "PUT", input),
};
